import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { git } from '../electron/git';
import { safeRelative, Workspaces } from '../electron/workspace';
import { GitLab, serverUrl } from '../electron/gitlab';
import type { Settings } from '../shared/types';

const settings: Settings = {
  server: 'https://example.test',
  caFile: '',
  authorName: 'Test',
  authorEmail: 'test@example.test',
  javaHome: '',
  jdtlsHome: '',
  projectJdks: '',
};
test('server and repository path validation', () => {
  assert.equal(serverUrl('https://git.example.test/gitlab/'), 'https://git.example.test/gitlab');
  for (const bad of [
    'http://example.test',
    'https://user:secret@example.test',
    'https://example.test/?token=x',
  ])
    assert.throws(() => serverUrl(bad));
  for (const bad of ['../x', '/x', 'a/../../x', 'a\\b', '.git/config', 'a/./b'])
    assert.throws(() => safeRelative(bad));
  assert.equal(safeRelative('src/Hello.java'), 'src/Hello.java');
});
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mr-editor-test-'));
  const remote = path.join(root, 'remote.git'),
    seed = path.join(root, 'seed');
  await git(['init', '--bare', remote], root);
  await mkdir(seed);
  await git(['init', '-b', 'main'], seed);
  await git(['config', 'user.name', 'Test'], seed);
  await git(['config', 'user.email', 'test@example.test'], seed);
  const original = 'class Hello {\n  int a = 1;\n  int b = 2;\n}\n\n';
  await writeFile(path.join(seed, 'Hello.java'), original);
  await git(['add', '.'], seed);
  await git(['commit', '-m', 'base'], seed);
  const base = await git(['rev-parse', 'HEAD'], seed);
  await git(['checkout', '-b', 'agent'], seed);
  const after = original.replace('a = 1', 'a = 3');
  await writeFile(path.join(seed, 'Hello.java'), after);
  await git(['commit', '-am', 'agent change'], seed);
  const head = await git(['rev-parse', 'HEAD'], seed);
  await git(['remote', 'add', 'origin', remote], seed);
  await git(['push', 'origin', 'main', 'agent'], seed);
  const wsRoot = path.join(root, 'workspaces'),
    key = 'a'.repeat(24),
    dir = path.join(wsRoot, key),
    tree = path.join(dir, 'tree');
  await mkdir(dir, { recursive: true });
  await git(['clone', '--branch', 'agent', remote, tree], root);
  await git(['remote', 'add', 'target', remote], tree);
  await writeFile(
    path.join(dir, 'session.json'),
    JSON.stringify({
      key,
      project: 1,
      iid: 1,
      source: 1,
      branch: 'agent',
      target: 'main',
      head,
      base,
      drafts: {},
      conflicts: [],
      trusted: false,
    }),
  );
  const api = new GitLab({ server: settings.server, token: 'not-a-real-token' });
  api.mr = async () =>
    ({
      state: 'opened',
      source_branch: 'agent',
      source_project_id: 1,
      target_branch: 'main',
      target_project_id: 1,
    }) as any;
  // Local remotes do not invoke askpass or require network access.
  const ws = new Workspaces(
    wsRoot,
    api,
    () => settings,
    () => {},
  );
  return { ws, key, root, remote, seed, tree, after, base, head };
}
test('merging the target updates only the source and refreshes the diff base', async () => {
  const f = await fixture();
  assert.equal(await f.ws.refreshTarget(f.key), false);
  await git(['checkout', 'main'], f.seed);
  await writeFile(path.join(f.seed, 'Target.java'), 'class Target {}\n');
  await git(['add', 'Target.java'], f.seed);
  await git(['commit', '-m', 'target change'], f.seed);
  await git(['push', 'origin', 'main'], f.seed);
  const targetHead = await git(['rev-parse', 'HEAD'], f.seed);
  assert.equal(await f.ws.refreshTarget(f.key), true);

  const next = await f.ws.mergeTarget(f.key);
  assert.equal(next.base, targetHead);
  assert.equal(next.targetAhead, false);
  assert.deepEqual(
    next.files.map((file) => file.path),
    ['Hello.java'],
  );
  assert.equal(await git(['rev-parse', 'HEAD^1'], f.tree), f.head);
  assert.equal(await git(['rev-parse', 'HEAD^2'], f.tree), targetHead);
  assert.equal(await git(['--git-dir', f.remote, 'rev-parse', 'main'], f.root), targetHead);
  assert.equal(await git(['--git-dir', f.remote, 'rev-parse', 'agent'], f.root), next.head);
});
test('a target conflict leaves the source branch and worktree intact', async () => {
  const f = await fixture();
  await git(['checkout', 'main'], f.seed);
  await writeFile(path.join(f.seed, 'Hello.java'), f.after.replace('a = 3', 'a = 4'));
  await git(['commit', '-am', 'conflicting target change'], f.seed);
  await git(['push', 'origin', 'main'], f.seed);

  await assert.rejects(f.ws.mergeTarget(f.key), /Конфликт веток/);
  const cancelled = await f.ws.mergeTarget(
    f.key,
    async (details) => {
      assert.equal(details.files[0].path, 'Hello.java');
      assert.match(details.files[0].baseText!, /a = 1/);
      return null;
    },
    true,
  );
  assert.equal(cancelled, null);
  assert.equal(await git(['--git-dir', f.remote, 'rev-parse', 'agent'], f.root), f.head);
  assert.equal(await git(['status', '--porcelain'], f.tree), '');
  assert.equal(await readFile(path.join(f.tree, 'Hello.java'), 'utf8'), f.after);

  const resolved = f.after.replace('a = 3', 'a = 9');
  const next = await f.ws.mergeTarget(
    f.key,
    async (_details, apply) => {
      await assert.rejects(
        apply([
          { path: 'Hello.java', choice: 'edit', text: '<<<<<<< HEAD\n=======\n>>>>>>> main\n' },
        ]),
        /маркеры конфликта/,
      );
      assert.equal(await git(['--git-dir', f.remote, 'rev-parse', 'agent'], f.root), f.head);
      return apply([{ path: 'Hello.java', choice: 'edit', text: resolved }]);
    },
    true,
  );
  assert.equal(next?.files[0].after, resolved);
  assert.equal(await git(['rev-parse', 'HEAD^1'], f.tree), f.head);
  assert.equal(
    await git(['rev-parse', 'HEAD^2'], f.tree),
    await git(['rev-parse', 'main'], f.seed),
  );
});
test('snapshot preserves final newlines; drafts survive restart; push creates exactly one commit', async () => {
  const f = await fixture();
  assert.equal((await f.ws.snapshot(f.key)).files[0].after, f.after);
  const edited = f.after.replace('a = 3', 'a = 4');
  await f.ws.draft(f.key, 'Hello.java', edited);
  assert.equal(await readFile(path.join(f.tree, 'Hello.java'), 'utf8'), edited);
  const result = await f.ws.send(f.key, 'Small correction');
  assert.equal(result.workspace.files[0].after, edited);
  assert.deepEqual(result.workspace.drafts, {});
  assert.equal(
    await git(['--git-dir', f.remote, 'rev-list', '--count', `${f.head}..agent`], f.root),
    '1',
  );
  await assert.rejects(f.ws.send(f.key, 'duplicate'), /Нет правок/);
});
test('remote changes preserve draft and require review before pushing', async () => {
  const f = await fixture();
  await f.ws.draft(f.key, 'Hello.java', f.after.replace('a = 3', 'a = 4'));
  await writeFile(path.join(f.seed, 'Other.java'), 'class Other {}\n');
  await git(['add', '.'], f.seed);
  await git(['commit', '-m', 'concurrent'], f.seed);
  await git(['push', 'origin', 'agent'], f.seed);
  const result = await f.ws.send(f.key, 'correction');
  assert.match(result.message, /Проверьте/);
  assert.match(result.workspace.drafts['Hello.java'], /a = 4/);
  assert.equal(
    await git(['--git-dir', f.remote, 'rev-list', '--count', `${f.head}..agent`], f.root),
    '1',
  );
  const sent = await f.ws.send(f.key, 'correction');
  assert.deepEqual(sent.workspace.drafts, {});
});
test('conflicting upstream edit remains a recoverable draft', async () => {
  const f = await fixture();
  await f.ws.draft(f.key, 'Hello.java', f.after.replace('a = 3', 'a = 4'));
  await writeFile(path.join(f.seed, 'Hello.java'), f.after.replace('a = 3', 'a = 5'));
  await git(['commit', '-am', 'concurrent'], f.seed);
  await git(['push', 'origin', 'agent'], f.seed);
  const result = await f.ws.send(f.key, 'correction');
  assert.deepEqual(result.workspace.conflicts, ['Hello.java']);
  assert.match(result.workspace.drafts['Hello.java'], /<<<<<<</);
  await assert.rejects(f.ws.send(f.key, 'correction'), /конфликты/);
  await f.ws.draft(f.key, 'Hello.java', f.after.replace('a = 3', 'a = 6'));
  assert.deepEqual((await f.ws.send(f.key, 'resolved')).workspace.conflicts, []);
});
test('symlink and junction components cannot be edited', async () => {
  const f = await fixture();
  const outside = path.join(f.root, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'secret'), 'untouched');
  await symlink(
    outside,
    path.join(f.tree, 'link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(f.ws.file(f.key, 'link/secret'), /symlink/);
  assert.equal(await readFile(path.join(outside, 'secret'), 'utf8'), 'untouched');
});
test('retry after successful push with lost response does not duplicate commit', async () => {
  const f = await fixture();
  await f.ws.draft(f.key, 'Hello.java', f.after.replace('a = 3', 'a = 7'));
  await git(
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-am', 'correction'],
    f.tree,
  );
  const s = await f.ws.session(f.key);
  s.pending = await git(['rev-parse', 'HEAD'], f.tree);
  await f.ws.persist(s);
  await git(['push', 'origin', 'HEAD:refs/heads/agent'], f.tree);
  const result = await f.ws.send(f.key, 'retry');
  assert.match(result.message, /уже присутствует/);
  assert.deepEqual(result.workspace.drafts, {});
  assert.equal(
    await git(['--git-dir', f.remote, 'rev-list', '--count', `${f.head}..agent`], f.root),
    '1',
  );
});
test('pending local commit can be transferred after concurrent upstream change', async () => {
  const f = await fixture();
  await f.ws.draft(f.key, 'Hello.java', f.after.replace('a = 3', 'a = 8'));
  await git(
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-am', 'pending'],
    f.tree,
  );
  const s = await f.ws.session(f.key);
  s.pending = await git(['rev-parse', 'HEAD'], f.tree);
  await f.ws.persist(s);
  await writeFile(path.join(f.seed, 'Other.java'), 'class Other {}\n');
  await git(['add', '.'], f.seed);
  await git(['commit', '-m', 'concurrent'], f.seed);
  await git(['push', 'origin', 'agent'], f.seed);
  const result = await f.ws.send(f.key, 'retry');
  assert.match(result.message, /Проверьте/);
  assert.match(result.workspace.drafts['Hello.java'], /a = 8/);
  await f.ws.send(f.key, 'correction');
  assert.equal(
    await git(['--git-dir', f.remote, 'rev-list', '--count', `${f.head}..agent`], f.root),
    '2',
  );
});
