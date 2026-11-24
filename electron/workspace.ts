import { mkdir, readFile, writeFile, rename, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { git, GitError } from './git.js';
import { prepareConflicts, type ResolveConflicts } from './conflicts.js';
import { GitLab } from './gitlab.js';
import type { Workspace, Settings, ChangedFile } from '../shared/types.js';

interface Session {
  key: string;
  project: number;
  iid: number;
  source: number;
  branch: string;
  target: string;
  targetHead?: string;
  head: string;
  base: string;
  drafts: Record<string, string>;
  conflicts: string[];
  trusted: boolean;
  pending?: string;
}
export function safeRelative(value: string) {
  if (
    !value ||
    value.includes('\0') ||
    value.includes('\\') ||
    path.posix.isAbsolute(value) ||
    value.split('/').some((p) => p === '..' || p === '.' || p.toLowerCase() === '.git')
  )
    throw new Error('Недопустимый путь файла.');
  return value;
}
export class Workspaces {
  private preloads = new Map<number, Promise<string>>();
  private sessions = new Map<string, Session>();
  private busy = new Set<string>();
  private fileCache = new Map<string, ChangedFile[]>();
  isBusy() {
    return this.busy.size > 0;
  }
  constructor(
    readonly root: string,
    readonly api: GitLab,
    readonly settings: () => Settings,
    readonly status: (message: string) => void,
  ) {}
  directory(key: string) {
    if (!/^[a-f0-9]{24}$/.test(key)) throw new Error('Недопустимый workspace.');
    return path.join(this.root, key);
  }
  tree(key: string) {
    return path.join(this.directory(key), 'tree');
  }
  async session(key: string) {
    let session = this.sessions.get(key);
    if (!session) {
      session = JSON.parse(
        await readFile(path.join(this.directory(key), 'session.json'), 'utf8'),
      ) as Session;
      this.sessions.set(key, session);
    }
    return session;
  }
  async persist(s: Session) {
    const filename = path.join(this.directory(s.key), 'session.json');
    await writeFile(filename + '.tmp', JSON.stringify(s), { mode: 0o600 });
    await rename(filename + '.tmp', filename);
  }
  async exclusive<T>(key: string, fn: () => Promise<T>) {
    if (this.busy.has(key)) throw new Error('Дождитесь завершения операции с этим МРом.');
    this.busy.add(key);
    try {
      return await fn();
    } finally {
      this.busy.delete(key);
    }
  }
  private repositoryUrl(value: string) {
    const url = new URL(value);
    if (
      url.origin !== new URL(this.api.connection.server).origin ||
      url.username ||
      url.password ||
      url.protocol !== 'https:'
    )
      throw new Error('Git URL должен принадлежать подключённому серверу.');
    return value;
  }
  preload(project: number) {
    const active = this.preloads.get(project);
    if (active) return active;
    const task = (async () => {
      const repo = await this.api.project(project);
      const url = this.repositoryUrl(repo.http_url_to_repo);
      const key = createHash('sha256').update(url).digest('hex');
      const cache = path.join(this.root, 'projects', key + '.git');
      await mkdir(path.dirname(cache), { recursive: true });
      await git(['init', '--bare', '--initial-branch=preloaded', cache], this.root);
      await git(
        ['--git-dir', cache, 'fetch', '--no-tags', url, '+HEAD:refs/heads/preloaded'],
        this.root,
        this.api.connection,
      );
      return cache;
    })();
    this.preloads.set(project, task);
    void task.catch(() => this.preloads.delete(project));
    return task;
  }
  async open(project: number, iid: number): Promise<Workspace> {
    const key = createHash('sha256')
      .update(`${this.api.connection.server}/${project}/${iid}`)
      .digest('hex')
      .slice(0, 24);
    return this.exclusive(key, async () => {
      const dir = this.directory(key);
      await mkdir(dir, { recursive: true });
      const mr = await this.api.mr(project, iid);
      try {
        const existing = await this.session(key);
        if (mr.source_project_id !== existing.source || mr.source_branch !== existing.branch)
          throw new Error('Исходная ветка МРа изменилась.');
        const clean = !Object.keys(existing.drafts).length && !existing.pending;
        if (clean) {
          await git(
            ['fetch', 'origin', `refs/heads/${existing.branch}`],
            this.tree(key),
            this.api.connection,
          );
          const head = await git(['rev-parse', 'FETCH_HEAD'], this.tree(key));
          const targetHead = await this.fetchTarget(existing, mr.target_branch);
          const base = await git(['merge-base', head, targetHead], this.tree(key));
          await git(['reset', '--hard', head], this.tree(key));
          existing.head = head;
          existing.base = base;
        } else {
          await this.fetchTarget(existing, mr.target_branch);
          this.status('Восстановлен черновик. Актуальность ветки будет проверена перед отправкой.');
        }
        await this.persist(existing);
        for (const [filename, content] of Object.entries(existing.drafts)) {
          await writeFile(await this.file(key, filename, true), content);
        }
        return this.snapshot(key);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      if (!mr.source_project_id || !mr.diff_refs?.base_sha)
        throw new Error('Исходная ветка удалена или diff ещё не готов.');
      const source = await this.api.project(mr.source_project_id);
      const target = await this.api.project(project);
      for (const repo of [source, target]) this.repositoryUrl(repo.http_url_to_repo);
      this.status('Загрузка репозитория…');
      const cache = path.join(dir, 'repository.git');
      const preloaded = await this.preloads.get(project)?.catch(() => undefined);
      const cacheExists = await lstat(cache).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (preloaded && !cacheExists) {
        await git(['clone', '--bare', preloaded, cache], dir);
      } else {
        await git(['init', '--bare', cache], dir);
      }
      for (const [name, url] of [
        ['origin', source.http_url_to_repo],
        ['target', target.http_url_to_repo],
      ]) {
        await git(['--git-dir', cache, 'remote', 'set-url', name, url], dir).catch(() =>
          git(['--git-dir', cache, 'remote', 'add', name, url], dir),
        );
      }
      await git(
        ['--git-dir', cache, 'fetch', 'origin', `refs/heads/${mr.source_branch}`],
        dir,
        this.api.connection,
      );
      const head = await git(['--git-dir', cache, 'rev-parse', 'FETCH_HEAD'], dir);
      await git(
        ['--git-dir', cache, 'fetch', 'target', `refs/heads/${mr.target_branch}`],
        dir,
        this.api.connection,
      );
      const targetHead = await git(['--git-dir', cache, 'rev-parse', 'FETCH_HEAD'], dir);
      const base = await git(['--git-dir', cache, 'merge-base', head, targetHead], dir);
      await git(['--git-dir', cache, 'worktree', 'add', '--detach', this.tree(key), head], dir);
      const session: Session = {
        key,
        project,
        iid,
        source: source.id,
        branch: mr.source_branch,
        target: mr.target_branch,
        targetHead,
        head,
        base,
        drafts: {},
        conflicts: [],
        trusted: false,
      };
      this.sessions.set(key, session);
      await this.persist(session);
      return this.snapshot(key);
    });
  }
  private async fetchTarget(s: Session, branch = s.target) {
    const cwd = this.tree(s.key);
    await git(['fetch', 'target', `refs/heads/${branch}`], cwd, this.api.connection);
    s.targetHead = await git(['rev-parse', 'FETCH_HEAD'], cwd);
    s.target = branch;
    return s.targetHead;
  }
  private async targetAhead(s: Session) {
    if (!s.targetHead) return false;
    return (
      (await git(['rev-list', '--count', `${s.head}..${s.targetHead}`], this.tree(s.key))) !== '0'
    );
  }
  async refreshTarget(key: string) {
    return this.exclusive(key, async () => {
      const s = await this.session(key);
      await this.fetchTarget(s);
      await this.persist(s);
      return this.targetAhead(s);
    });
  }
  async mergeTarget(key: string, resolve?: ResolveConflicts, conflictOnly = false) {
    return this.exclusive(key, async () => {
      const s = await this.session(key);
      const cwd = this.tree(key);
      const checkWorkspace = async () => {
        if (s.pending || s.conflicts.length || Object.keys(s.drafts).length)
          throw new Error('Сначала отправьте или отмените локальные правки.');
        if (await git(['status', '--porcelain', '--untracked-files=no'], cwd))
          throw new Error('В рабочей копии есть несохранённые изменения.');
      };
      const fetchHeads = async () => {
        await checkWorkspace();
        const mr = await this.api.mr(s.project, s.iid);
        if (
          mr.state !== 'opened' ||
          mr.source_branch !== s.branch ||
          mr.source_project_id !== s.source ||
          mr.target_branch !== s.target ||
          mr.target_project_id !== s.project
        )
          throw new Error('МР закрыт или его ветки изменились.');
        this.status(`Проверка веток ${s.branch} и ${s.target}…`);
        await git(['fetch', 'origin', `refs/heads/${s.branch}`], cwd, this.api.connection);
        const sourceHead = await git(['rev-parse', 'FETCH_HEAD'], cwd);
        if (sourceHead !== s.head) throw new Error('Исходная ветка обновилась. Переоткройте МР.');
        return { sourceHead, targetHead: await this.fetchTarget(s) };
      };
      const { sourceHead, targetHead } = await fetchHeads();
      const publish = async (head: string) => {
        this.status(`Отправка обновлённой ветки ${s.branch}…`);
        await git(['push', 'origin', `${head}:refs/heads/${s.branch}`], cwd, this.api.connection);
        await git(['reset', '--hard', head], cwd);
        s.head = head;
        s.base = targetHead;
        await this.persist(s);
        return this.snapshot(key);
      };
      const commitTree = (tree: string) => {
        const settings = this.settings();
        const authorArgs = [
          ...(settings.authorName ? ['-c', `user.name=${settings.authorName}`] : []),
          ...(settings.authorEmail ? ['-c', `user.email=${settings.authorEmail}`] : []),
        ];
        return git(
          [
            ...authorArgs,
            '-c',
            'commit.gpgsign=false',
            'commit-tree',
            tree,
            '-p',
            sourceHead,
            '-p',
            targetHead,
            '-m',
            `Merge ${s.target} into ${s.branch}`,
          ],
          cwd,
        );
      };
      const base = await git(['merge-base', sourceHead, targetHead], cwd);
      const noConflict = () => {
        if (conflictOnly) throw new Error('Между ветками больше нет конфликтов.');
      };
      if (base === targetHead) {
        noConflict();
        await this.persist(s);
        return this.snapshot(key);
      }
      if (base === sourceHead) {
        noConflict();
        return publish(targetHead);
      }
      let tree: string;
      try {
        tree = (
          await git(
            ['merge-tree', '--write-tree', '-z', sourceHead, targetHead],
            cwd,
            undefined,
            true,
          )
        )
          .split('\0')[0]
          .trimEnd();
      } catch (error) {
        if (!(error instanceof GitError) || error.exitCode !== 1) throw error;
        if (!resolve) throw new Error(`Конфликт веток ${s.branch} и ${s.target}.`);
        const plan = await prepareConflicts(cwd, error.stdout);
        return resolve(
          { sourceBranch: s.branch, targetBranch: s.target, files: plan.files },
          async (choices) => {
            if ((await fetchHeads()).targetHead !== targetHead)
              throw new Error(
                'Целевая ветка обновилась. Закройте окно и откройте конфликты заново.',
              );
            return publish(await commitTree(await plan.resolvedTree(choices)));
          },
        );
      }
      noConflict();
      return publish(await commitTree(tree));
    });
  }
  async file(key: string, relative: string, allowMissing = false) {
    safeRelative(relative);
    const root = await realpath(this.tree(key));
    const candidate = path.join(root, relative);
    let part = root;
    for (const segment of relative.split('/')) {
      part = path.join(part, segment);
      const stat = await lstat(part).catch((e) => {
        if (allowMissing && e.code === 'ENOENT') return undefined;
        throw e;
      });
      if (!stat) break;
      if (stat.isSymbolicLink()) throw new Error('Редактирование symlink запрещено.');
    }
    if (!candidate.startsWith(root + path.sep)) throw new Error('Путь за пределами workspace.');
    if (allowMissing) await mkdir(path.dirname(candidate), { recursive: true });
    return candidate;
  }
  async snapshot(key: string): Promise<Workspace> {
    const s = await this.session(key),
      cwd = this.tree(key);
    const raw = await git(
      ['diff', '--name-status', '-z', '--find-renames', s.base, s.head],
      cwd,
      undefined,
      true,
    );
    const tokens = raw.split('\0').filter(Boolean),
      files: ChangedFile[] = [];
    for (let i = 0; i < tokens.length;) {
      const status = tokens[i++];
      const oldPath = tokens[i++];
      const filename = /^[RC]/.test(status) ? tokens[i++] : oldPath;
      const show = async (ref: string, p: string) => {
        try {
          return await git(['show', `${ref}:${p}`], cwd, undefined, true);
        } catch {
          return '';
        }
      };
      const [before, after, mode] = await Promise.all([
        status === 'A' ? '' : show(s.base, oldPath),
        status === 'D' ? '' : show(s.head, filename),
        git(['ls-tree', s.head, '--', filename], cwd),
      ]);
      files.push({
        oldPath,
        path: filename,
        status: status === 'D' && s.drafts[filename] !== undefined ? 'M' : status[0],
        before,
        after,
        binary: before.includes('\0') || after.includes('\0'),
        special: /^(120000|160000)/.test(mode),
      });
    }
    for (const filename of Object.keys(s.drafts)) {
      if (!files.some((f) => f.path === filename)) {
        let after = '';
        try {
          after = await git(['show', `${s.head}:${filename}`], cwd, undefined, true);
        } catch {
          /* File removed upstream. Draft remains available. */
        }
        files.push({
          oldPath: filename,
          path: filename,
          status: 'M',
          binary: false,
          before: after,
          after,
        });
      }
    }
    this.fileCache.set(key, files);
    return {
      key,
      head: s.head,
      base: s.base,
      files,
      drafts: { ...s.drafts },
      conflicts: [...s.conflicts],
      trusted: s.trusted,
      pending: !!s.pending,
      targetAhead: await this.targetAhead(s),
    };
  }
  async draft(key: string, filename: string, content: string) {
    return this.exclusive(key, async () => {
      const s = await this.session(key);
      if (s.pending)
        throw new Error('Коммит уже создан. Сначала повторите отправку или отмените правки.');
      if (content.length > 8 * 1024 * 1024)
        throw new Error('Файл слишком большой для редактирования.');
      const files = this.fileCache.get(key) ?? (await this.snapshot(key)).files;
      const file = files.find((f) => f.path === filename);
      if (!file || file.status === 'D' || file.binary || file.special)
        throw new Error('Файл недоступен для редактирования.');
      const target = await this.file(key, filename, true);
      if (content === file.after) delete s.drafts[filename];
      else s.drafts[filename] = content;
      if (!/^(<<<<<<< |=======\r?$|>>>>>>> )/m.test(content))
        s.conflicts = s.conflicts.filter((p) => p !== filename);
      await this.persist(s);
      await writeFile(target, content);
    });
  }
  async discard(key: string) {
    return this.exclusive(key, async () => {
      const s = await this.session(key);
      await git(['reset', '--hard', s.head], this.tree(key));
      if (Object.keys(s.drafts).length)
        await git(['clean', '-f', '--', ...Object.keys(s.drafts)], this.tree(key));
      s.drafts = {};
      s.conflicts = [];
      s.pending = undefined;
      await this.persist(s);
      return this.snapshot(key);
    });
  }
  async send(key: string, message: string) {
    return this.exclusive(key, async () => {
      const s = await this.session(key),
        cwd = this.tree(key);
      const localHead = await git(['rev-parse', 'HEAD'], cwd);
      if (s.pending && localHead === s.head) {
        s.pending = undefined;
        for (const [filename, content] of Object.entries(s.drafts))
          await writeFile(await this.file(key, filename, true), content);
        await this.persist(s);
      } else if (!s.pending && localHead !== s.head) {
        const parent = await git(['rev-parse', 'HEAD^'], cwd);
        if (parent !== s.head || !Object.keys(s.drafts).length)
          throw new Error(
            'Локальная история workspace изменилась неожиданно. Черновики сохранены; требуется проверка кэша.',
          );
        s.pending = localHead;
        await this.persist(s);
      } else if (s.pending && localHead !== s.pending)
        throw new Error('HEAD не соответствует сохранённому коммиту. Черновики сохранены.');
      const mr = await this.api.mr(s.project, s.iid);
      if (
        mr.state !== 'opened' ||
        mr.source_branch !== s.branch ||
        mr.source_project_id !== s.source
      )
        throw new Error('МР закрыт или исходная ветка изменилась.');
      this.status('Проверка исходной ветки…');
      await git(['fetch', 'origin', `refs/heads/${s.branch}`], cwd, this.api.connection);
      const remote = await git(['rev-parse', 'FETCH_HEAD'], cwd);
      if (
        s.pending &&
        (await git(['merge-base', '--is-ancestor', s.pending, remote], cwd).then(
          () => true,
          () => false,
        ))
      ) {
        s.head = remote;
        s.pending = undefined;
        s.drafts = {};
        s.conflicts = [];
        await git(['reset', '--hard', remote], cwd);
        await this.persist(s);
        return {
          workspace: await this.snapshot(key),
          message: 'Коммит уже присутствует в удалённой ветке.',
        };
      }
      if (remote !== s.head) {
        if (s.pending) {
          await git(['reset', '--hard', s.head], cwd);
          for (const [filename, content] of Object.entries(s.drafts))
            await writeFile(await this.file(key, filename), content);
          s.pending = undefined;
          await this.persist(s);
        }
        this.status('Перенос правок на обновлённую ветку…');
        let stash = '';
        if (Object.keys(s.drafts).length) {
          await git(['stash', 'push', '-m', 'MR Editor recovery'], cwd);
          stash = await git(['rev-parse', 'refs/stash'], cwd);
        }
        await git(['reset', '--hard', remote], cwd);
        s.head = remote;
        if (stash) {
          let applyError: unknown;
          await git(['stash', 'apply', stash], cwd).catch((e) => {
            applyError = e;
          });
          s.conflicts = (await git(['diff', '--name-only', '--diff-filter=U', '-z'], cwd))
            .split('\0')
            .filter(Boolean);
          if (applyError && !s.conflicts.length) {
            await this.persist(s);
            throw new Error(
              'Не удалось перенести черновик. Он сохранён; требуется проверка файлов перед отправкой.',
            );
          }
          const affected = new Set([
            ...Object.keys(s.drafts),
            ...s.conflicts,
            ...(await git(['diff', '--name-only', '-z', 'HEAD'], cwd, undefined, true))
              .split('\0')
              .filter(Boolean),
          ]);
          for (const filename of affected) {
            try {
              s.drafts[filename] = await readFile(await this.file(key, filename), 'utf8');
            } catch (error) {
              if (
                (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
                s.drafts[filename] === undefined
              )
                throw error;
              await writeFile(await this.file(key, filename, true), s.drafts[filename]);
              if (!s.conflicts.includes(filename)) s.conflicts.push(filename);
            }
          }
        }
        await this.persist(s);
        return {
          workspace: await this.snapshot(key),
          message: s.conflicts.length
            ? 'Ветка обновилась. Разрешите конфликты и отправьте повторно.'
            : 'Ветка обновилась. Проверьте перенесённые правки и отправьте повторно.',
        };
      }
      if (s.conflicts.length) throw new Error('Сначала сохраните разрешённые конфликты.');
      if (!message.trim()) throw new Error('Введите сообщение коммита.');
      const settings = this.settings();
      if (!s.pending) {
        const filenames = Object.keys(s.drafts);
        if (!filenames.length) throw new Error('Нет правок для отправки.');
        for (const filename of filenames) await this.file(key, filename);
        await git(['add', '--', ...filenames], cwd);
        if (!(await git(['diff', '--cached', '--name-only'], cwd)))
          throw new Error('Нет правок для отправки.');
        const authorArgs = [
          ...(settings.authorName ? ['-c', `user.name=${settings.authorName}`] : []),
          ...(settings.authorEmail ? ['-c', `user.email=${settings.authorEmail}`] : []),
        ];
        this.status('Создание коммита…');
        await git([...authorArgs, '-c', 'commit.gpgsign=false', 'commit', '-m', message], cwd);
        s.pending = await git(['rev-parse', 'HEAD'], cwd);
        await this.persist(s);
      }
      this.status('Отправка коммита…');
      await git(['push', 'origin', `HEAD:refs/heads/${s.branch}`], cwd, this.api.connection);
      s.head = s.pending;
      s.pending = undefined;
      s.drafts = {};
      await this.persist(s);
      return { workspace: await this.snapshot(key), message: 'Правки отправлены.' };
    });
  }
  async trust(key: string) {
    const s = await this.session(key);
    s.trusted = true;
    await this.persist(s);
  }
  async uri(key: string, filename: string) {
    return pathToFileURL(await this.file(key, filename)).href;
  }
}
