import { lazy, Suspense, useMemo, useEffect, useRef, useState } from 'react';
import type {
  Discussion,
  Jdk,
  MergeRequest,
  MrDescription,
  Project,
  Settings,
  User,
  Workspace,
} from '../shared/types';
const Editor = lazy(() => import('./Editor').then((module) => ({ default: module.Editor })));
import { visibleDiscussions, type DiscussionBlock } from './discussionPositions';
import { DescriptionWindow } from './DescriptionWindow';
import { FileTree, filesInTreeOrder } from './FileTree';
import { usePagedList } from './usePagedList';

const api = window.api;
const isMergeStatusPending = (status: string) =>
  ['unchecked', 'checking', 'preparing', 'approvals_syncing'].includes(status);
function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 4v6h-6M20 10a8 8 0 1 0-.5 6" />
    </svg>
  );
}

export function App() {
  const [settings, setSettings] = useState<Settings>();
  const [jdks, setJdks] = useState<Jdk[]>([]);
  const [jdkError, setJdkError] = useState('');
  const [jdkLoading, setJdkLoading] = useState(false);
  const [user, setUser] = useState<User | null>(null),
    [token, setToken] = useState('');
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const [search, setSearch] = useState(''),
    [selector, setSelector] = useState(false);
  const [project, setProject] = useState<Project>(),
    [mrRefresh, setMrRefresh] = useState(0),
    [filter, setFilter] = useState('opened');
  const [mr, setMr] = useState<MergeRequest>(),
    [workspace, setWorkspace] = useState<Workspace>(),
    [filePath, setFilePath] = useState('');
  const [description, setDescription] = useState<Promise<MrDescription>>();
  const [showSettings, setShowSettings] = useState(false);
  const [discussions, setDiscussions] = useState<Discussion[]>([]);
  const [discussionBlock, setDiscussionBlock] = useState<DiscussionBlock>();
  const visibleThreads = useMemo(() => visibleDiscussions(discussions), [discussions]);
  const blockThreads = visibleThreads.filter(({ id }) => discussionBlock?.ids.includes(id));
  const threadList = useRef<HTMLDivElement>(null);
  const [fileEntry, setFileEntry] = useState<-1 | 1>();
  const [fileSelection, setFileSelection] = useState(0);
  const [checkingHead, setCheckingHead] = useState<string>();
  const codePanel = useRef<HTMLElement>(null);
  const [body, setBody] = useState(''),
    [reply, setReply] = useState<string>();
  const [commit, setCommit] = useState(''),
    [sendDialog, setSendDialog] = useState(false),
    [mergeDialog, setMergeDialog] = useState(false),
    [squash, setSquash] = useState(false),
    [removeSource, setRemoveSource] = useState(false);
  const [javaReady, setJavaReady] = useState(false),
    [trustDialog, setTrustDialog] = useState(false);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const writeError = useRef<unknown>(undefined);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const projectControl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!user || !selector) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !projectControl.current?.contains(event.target)) {
        setSelector(false);
      }
    };
    document.addEventListener('click', closeOnOutsideClick, true);
    return () => document.removeEventListener('click', closeOnOutsideClick, true);
  }, [user, selector]);

  useEffect(() => {
    void run(async () => {
      setSettings(await api.settings());
      setUser(await api.restore());
    });
    const off = api.onStatus((s) => setMessage(s.message));
    const beforeClose = api.onBeforeClose(() => {
      void (async () => {
        try {
          await writes.current;
          if (writeError.current) throw writeError.current;
          await api.closeReady();
        } catch (e) {
          setError(`Не удалось закрыть приложение: ${String(e)}`);
        }
      })();
    });
    const lsp = api.onLsp((e) => {
      if (e.method === 'java/status' || e.method === 'language/status')
        setMessage(e.params.message || e.params.type || 'Java: обновление проекта');
    });
    return () => {
      off();
      beforeClose();
      lsp();
    };
  }, []);
  const projectId = project?.id;
  useEffect(() => {
    if (user && projectId) void api.preloadProject(projectId).catch(() => {});
  }, [user, projectId]);
  const loadProjects = useMemo(
    () => (user && selector ? (page: number) => api.projects(search, page) : undefined),
    [user, selector, search],
  );
  const loadMrs = useMemo(
    () =>
      user && !mr && projectId ? (page: number) => api.mrs(projectId, page, filter) : undefined,
    [user, mr, projectId, filter, mrRefresh],
  );
  const projects = usePagedList(loadProjects, setError, 250);
  const mrs = usePagedList(loadMrs, setError);
  const flush = async () => {
    await writes.current;
    if (writeError.current) throw writeError.current;
  };
  useEffect(() => {
    if (!user || !settings?.lastProject || project) return;
    void run(async () => {
      const saved = await api.project(settings.lastProject!);
      setProject(saved);
    });
  }, [user, settings?.lastProject]);
  const change = (content: string) => {
    if (!workspace) return;
    const key = workspace.key,
      filename = filePath;
    setWorkspace((w) => (w ? { ...w, drafts: { ...w.drafts, [filename]: content } } : w));
    writes.current = writes.current
      .catch(() => {})
      .then(() => api.draft(key, filename, content))
      .then(
        () => {
          writeError.current = undefined;
        },
        (e) => {
          writeError.current = e;
          setError(`Черновик не сохранён: ${e.message}`);
        },
      );
  };
  const selectProject = (p: Project) =>
    void run(async () => {
      await flush();
      setCheckingHead(undefined);
      setProject(p);
      setSelector(false);
      setMr(undefined);
      setWorkspace(undefined);
      setJavaReady(false);
      await api.javaStop();
      if (settings) {
        const next = { ...settings, lastProject: p.id };
        setSettings(next);
        await api.saveSettings(next);
      }
    });
  const closeBlockDiscussions = () => {
    setDiscussionBlock(undefined);
    setReply(undefined);
    setBody('');
  };
  const open = (item: MergeRequest) =>
    void run(async () => {
      await flush();
      setJavaReady(false);
      const [current, ws] = await Promise.all([
        api.mr(project!.id, item.iid),
        api.open(project!.id, item.iid),
      ]);
      setMr(current);
      setWorkspace(ws);
      setFilePath(ws.files[0]?.path || '');
      setFileEntry(1);
      setCommit(`Fix: ${current.title.replace(/^Draft:\s*/i, '')}`);
      setDiscussions([]);
      closeBlockDiscussions();
    });
  const refreshMr = async () => {
    if (project && mr) {
      setMr(await api.mr(project.id, mr.iid));
      setDiscussions(await api.discussions(project.id, mr.iid));
    }
  };
  const discussionIid = mr?.iid;
  const discussionHead = workspace?.head;
  useEffect(() => {
    if (!projectId || !discussionIid) return;
    let active = true;
    void api.discussions(projectId, discussionIid).then(
      (threads) => {
        if (active) setDiscussions(threads);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [projectId, discussionIid, discussionHead]);
  const reviewIid = mr?.state === 'opened' ? mr.iid : undefined;
  useEffect(() => {
    if (!projectId || !reviewIid || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await api.mr(projectId, reviewIid);
        if (!active) return;
        setMr(current);
        if (
          checkingHead &&
          (current.state !== 'opened' ||
            (current.sha === checkingHead && !isMergeStatusPending(current.detailed_merge_status)))
        )
          setCheckingHead(undefined);
      } catch {
        // Keep the last known status while GitLab is unavailable.
      } finally {
        if (active) timer = setTimeout(poll, checkingHead ? 1000 : 5000);
      }
    };
    timer = setTimeout(poll, checkingHead ? 0 : 3000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [projectId, reviewIid, busy, checkingHead]);
  const leaveMr = async () => {
    setMr(undefined);
    setWorkspace(undefined);
    setJavaReady(false);
    setCheckingHead(undefined);
    await api.javaStop();
  };
  const action = (name: string) =>
    void run(async () => {
      const leavesMr = name === 'close' || name === 'merge';
      if (leavesMr) await flush();
      await api.action(project!.id, mr!.iid, name, mr!.sha, { squash, removeSource });
      setMergeDialog(false);
      if (leavesMr) await leaveMr();
      else await refreshMr();
      setMessage('Действие выполнено.');
    });
  const file = workspace?.files.find((f) => f.path === filePath);
  useEffect(() => {
    closeBlockDiscussions();
  }, [filePath, workspace?.head, workspace?.base]);
  const unavailable = file?.binary || file?.special;
  useEffect(() => {
    if (unavailable) codePanel.current?.focus();
  }, [filePath, fileSelection, unavailable]);
  const selectFile = (path: string, direction?: -1 | 1) =>
    void run(async () => {
      await flush();
      setFileEntry(direction);
      setFilePath(path);
      setFileSelection((selection) => selection + 1);
    });
  const adjacentFile = (direction: -1 | 1) => {
    if (busy || !workspace) return;
    const files = filesInTreeOrder(workspace.files);
    const next = files[files.findIndex((item) => item.path === filePath) + direction];
    if (next) selectFile(next.path, direction);
  };
  const updateSource = (conflictsOnly: boolean) =>
    void run(async () => {
      if (!workspace || !mr) return;
      await flush();
      const next = await (conflictsOnly
        ? api.openConflict(workspace.key)
        : api.mergeTarget(workspace.key));
      if (next) {
        setWorkspace(next);
        if (!next.files.some((item) => item.path === filePath)) {
          setFileEntry(undefined);
          setFilePath(next.files[0]?.path ?? '');
        }
        setMessage(`Ветка ${mr.source_branch} обновлена.`);
      }
      await refreshMr();
    });
  const approved = !!user && !!mr?.approvedBy?.includes(user.id);
  const checkingMerge =
    mr?.state === 'opened' && (!!checkingHead || isMergeStatusPending(mr.detailed_merge_status));
  const branchConflict =
    mr?.state === 'opened' &&
    !checkingMerge &&
    (mr.has_conflicts || mr.detailed_merge_status === 'conflict');
  const changed = workspace
    ? Object.keys(workspace.drafts).filter(
        (p) => workspace.drafts[p] !== workspace.files.find((f) => f.path === p)?.after,
      )
    : [];
  const projectPath = project?.path_with_namespace ?? '';
  const projectNameStart = projectPath.lastIndexOf('/') + 1;

  if (!settings)
    return (
      <main className="welcome">
        <span className="spinner" />
        Загрузка…
      </main>
    );
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">↗</span> MR Editor
        </div>
        {user && (
          <div className="project-control" ref={projectControl}>
            <button aria-expanded={selector} onClick={() => setSelector(!selector)}>
              {project?.path_with_namespace || 'Выберите проект'} <span>⌄</span>
            </button>
            {selector && (
              <div className="project-menu">
                <input
                  autoFocus
                  placeholder="Поиск проектов…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="project-results">
                  {[...projects.rows]
                    .sort(
                      (a, b) =>
                        Number(!!b.starred) - Number(!!a.starred) || a.name.localeCompare(b.name),
                    )
                    .map((p) => (
                      <button key={p.id} onClick={() => selectProject(p)}>
                        <span className="star">{p.starred ? '★' : '·'}</span>
                        {p.path_with_namespace}
                      </button>
                    ))}
                  {!projects.loading && !projects.rows.length && <p>Проекты не найдены</p>}
                  {projects.loading && <p role="status">Загрузка проектов…</p>}
                  <div className="list-end" ref={projects.setEnd} aria-hidden="true" />
                </div>
              </div>
            )}
          </div>
        )}
        <div className="spacer" />
        <span className="muted">{user?.name}</span>
        {user && (
          <button
            className="quiet settings-button"
            aria-label="Настройки"
            title="Настройки"
            onClick={() => {
              setShowSettings(true);
              setJdkError('');
              setJdkLoading(true);
              void api
                .listJdks()
                .then(setJdks, (error) => setJdkError(String(error)))
                .finally(() => setJdkLoading(false));
            }}
          >
            <span aria-hidden="true">⚙</span>
          </button>
        )}
      </header>
      {error && (
        <div className="notice error" role="alert">
          {error}
          <button onClick={() => setError('')}>×</button>
        </div>
      )}
      {!user ? (
        <main className="welcome">
          <div className="connect-card">
            <div className="eyebrow">ВАШ КОД. ПАРА ПРАВОК. ГОТОВО.</div>
            <h1>
              От МРа до коммита
              <br />
              без переключения веток.
            </h1>
            <p className="muted">Подключите GitLab, чтобы открыть изменения в редакторе.</p>
            <label>
              Адрес GitLab
              <input
                value={settings.server}
                placeholder="https://gitlab.example.com"
                onChange={(e) => setSettings({ ...settings, server: e.target.value })}
              />
            </label>
            <label>
              Access token
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
              />
            </label>
            <p className="hint">
              Токену нужны права api и write_repository. Он хранится в системном хранилище секретов.
            </p>
            <label>
              Доверенный CA · необязательно
              <input
                value={settings.caFile}
                placeholder="/path/to/company-ca.pem"
                onChange={(e) => setSettings({ ...settings, caFile: e.target.value })}
              />
            </label>
            <button
              className="primary"
              disabled={busy || !token}
              onClick={() =>
                void run(async () => {
                  setUser(
                    await api.connect({ server: settings.server, token, caFile: settings.caFile }),
                  );
                  setToken('');
                  setSettings(await api.settings());
                  setSelector(true);
                })
              }
            >
              {busy ? 'Подключение…' : 'Подключиться →'}
            </button>
          </div>
        </main>
      ) : !mr ? (
        <main className="list-page">
          {project && (
            <div className="list-heading">
              <h1>
                {projectNameStart > 0 && (
                  <span className="project-namespace">{projectPath.slice(0, projectNameStart)}</span>
                )}
                {projectPath.slice(projectNameStart)}
              </h1>
              <div className="mr-filter">
                <select
                  aria-label="Статус МРов"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="opened">Открытые</option>
                  <option value="merged">Влитые</option>
                  <option value="closed">Закрытые</option>
                  <option value="all">Все</option>
                </select>
              </div>
              <button
                className="mr-icon-button"
                aria-label="Обновить список МРов"
                title="Обновить список МРов"
                disabled={busy}
                onClick={() => setMrRefresh((revision) => revision + 1)}
              >
                <RefreshIcon />
              </button>
            </div>
          )}
          {!project ? (
            <div className="empty">
              <span>⌘</span>
              <h2>Выберите проект</h2>
              <p>Найдите его в селекторе сверху слева.</p>
              <button onClick={() => setSelector(true)}>Открыть проекты</button>
            </div>
          ) : (
            <div className="mr-list">
              {mrs.rows.map((item) => (
                <button className="mr-row" key={item.id} disabled={busy} onClick={() => open(item)}>
                  <span className={`mr-icon ${item.state}`}>⑂</span>
                  <div>
                    <strong>{item.title}</strong>
                    <div className="muted">
                      !{item.iid} · {item.author.name} · {item.source_branch} → {item.target_branch}
                    </div>
                  </div>
                  <span className="spacer" />
                  <span className="badge">{item.head_pipeline?.status || item.state}</span>
                  <span>→</span>
                </button>
              ))}
              {!mrs.loading && !mrs.rows.length && <div className="empty">МРов нет</div>}
              {mrs.loading && <p role="status">Загрузка МРов…</p>}
              <div className="list-end" ref={mrs.setEnd} aria-hidden="true" />
            </div>
          )}
        </main>
      ) : (
        <>
          <section className="mr-header">
            <button
              className="mr-icon-button quiet"
              aria-label="Назад к списку МРов"
              title="Назад к списку МРов"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await flush();
                  await leaveMr();
                })
              }
            >
              <svg
                viewBox="0 0 24 24"
                width="17"
                height="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 12H5m7 7-7-7 7-7" />
              </svg>
            </button>
            <button
              className="mr-icon-button"
              aria-label="Обновить"
              title="Обновить МР"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await refreshMr();
                  if (workspace && mr.state === 'opened') {
                    const targetAhead = await api.refreshTarget(workspace.key);
                    setWorkspace((current) => current && { ...current, targetAhead });
                  }
                })
              }
            >
              <RefreshIcon />
            </button>
            <div className="mr-title">
              <h2>{mr.title}</h2>
              <div className="muted">
                !{mr.iid} · {mr.source_branch} → {mr.target_branch} · {mr.state}
              </div>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                const details = api.openDescription(
                  project!.id,
                  mr.iid,
                  project!.path_with_namespace,
                );
                void details.catch(() => {});
                setDescription(details);
              }}
            >
              Описание
            </button>
            <button
              className="primary"
              disabled={busy || !changed.length || mr.state !== 'opened'}
              onClick={() => setSendDialog(true)}
            >
              Отправить {changed.length > 0 && `· ${changed.length}`}
            </button>
          </section>
          <div className="review-actions">
            <span className="badge">CI: {mr.head_pipeline?.status || 'нет pipeline'}</span>
            {checkingMerge ? (
              <span className="merge-checking muted" role="status">
                <span className="spinner" aria-hidden="true" />
                Проверка возможности слияния…
              </span>
            ) : branchConflict ? (
              <button
                className="merge-conflict"
                disabled={busy || !workspace}
                onClick={() => updateSource(true)}
              >
                Конфликт веток · Разрешить…
              </button>
            ) : (
              <span className="muted">{mr.detailed_merge_status}</span>
            )}
            <span className="spacer" />
            {mr.state === 'opened' && (
              <>
                <button
                  className="approve-toggle"
                  aria-pressed={approved}
                  disabled={busy || mr.approvedBy === undefined}
                  title={mr.approvedBy === undefined ? 'Статус Approve недоступен' : undefined}
                  onClick={() => action(approved ? 'unapprove' : 'approve')}
                >
                  Approve{' '}
                  <span className="approve-indicator" aria-hidden="true">
                    {approved ? '✓' : ''}
                  </span>
                </button>
                <button disabled={busy} onClick={() => action(mr.draft ? 'ready' : 'draft')}>
                  {mr.draft ? 'Ready' : 'В draft'}
                </button>
                <button disabled={busy} onClick={() => action('close')}>
                  Закрыть
                </button>
                {workspace?.targetAhead && (
                  <button
                    disabled={
                      busy || !!changed.length || workspace.pending || !!workspace.conflicts.length
                    }
                    onClick={() => updateSource(false)}
                  >
                    Влить {mr.target_branch}
                  </button>
                )}
                <button
                  disabled={
                    busy ||
                    !!changed.length ||
                    mr.draft ||
                    checkingMerge ||
                    branchConflict ||
                    mr.detailed_merge_status !== 'mergeable'
                  }
                  onClick={() => setMergeDialog(true)}
                >
                  Merge…
                </button>
              </>
            )}
            {mr.state === 'closed' && (
              <button disabled={busy} onClick={() => action('reopen')}>
                Переоткрыть
              </button>
            )}
          </div>
          <div className="workbench">
            <aside className="files">
              <div className="panel-label">
                ИЗМЕНЕНИЯ <span>{workspace?.files.length}</span>
              </div>
              {workspace && (
                <FileTree
                  files={workspace.files}
                  selected={filePath}
                  changed={changed}
                  conflicts={workspace.conflicts}
                  disabled={busy}
                  onSelect={(f) => selectFile(f.path)}
                />
              )}
              <div className="spacer" />
              <button
                disabled={busy || javaReady}
                onClick={() => {
                  setError('');
                  setTrustDialog(true);
                }}
              >
                {javaReady ? '● Java подключена' : 'Подключить Java'}
              </button>
              <button
                className="quiet"
                disabled={busy || !changed.length}
                onClick={() => {
                  if (confirm('Удалить локальные правки этого МРа?'))
                    void run(async () => {
                      await flush();
                      const ws = await api.discard(workspace!.key);
                      setWorkspace(undefined);
                      setTimeout(() => setWorkspace(ws), 0);
                    });
                }}
              >
                Отменить правки…
              </button>
            </aside>
            <section
              className="code-panel"
              ref={codePanel}
              tabIndex={unavailable ? 0 : undefined}
              onKeyDown={(event) => {
                if (
                  event.target !== event.currentTarget ||
                  !unavailable ||
                  event.repeat ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  (event.key !== 'PageDown' && event.key !== 'PageUp')
                )
                  return;
                event.preventDefault();
                adjacentFile(event.key === 'PageDown' ? 1 : -1);
              }}
            >
              <div className="file-heading">
                {workspace?.conflicts.includes(filePath) && (
                  <button
                    disabled={busy}
                    onClick={() => change(workspace.drafts[filePath] ?? file?.after ?? '')}
                  >
                    Сохранить решение конфликта
                  </button>
                )}
                <span>{file?.path || 'Нет файлов'}</span>
                <span className="spacer" />
              </div>
              {file && workspace ? (
                file.binary || file.special ? (
                  <div className="empty">
                    Бинарный файл, symlink или submodule · просмотр недоступен
                  </div>
                ) : (
                  <Suspense fallback={<div className="empty">Загрузка редактора…</div>}>
                    <Editor
                      key={`${workspace.head}:${workspace.base}:${file.path}`}
                      file={file}
                      value={workspace.drafts[file.path] ?? file.after}
                      workspaceKey={workspace.key}
                      javaReady={javaReady}
                      pending={workspace.pending || busy}
                      onChange={change}
                      entry={fileEntry}
                      selection={fileSelection}
                      onAdjacentFile={adjacentFile}
                      discussions={discussions}
                      selectedBlockKey={discussionBlock?.key}
                      onDiscussion={(block, refresh) => {
                        if (!block) {
                          closeBlockDiscussions();
                        } else {
                          setDiscussionBlock(block);
                          if (!refresh && block.key !== discussionBlock?.key) {
                            setReply(undefined);
                            setBody('');
                            if (threadList.current) threadList.current.scrollTop = 0;
                          }
                        }
                      }}
                    />
                  </Suspense>
                )
              ) : (
                <div className="empty">Нет изменений для просмотра</div>
              )}
            </section>
            {discussionBlock && (
              <aside className="discussions">
                <div className="panel-label">
                  ОБСУЖДЕНИЯ
                  <button className="quiet" onClick={closeBlockDiscussions}>
                    ×
                  </button>
                </div>
                <div className="threads" ref={threadList}>
                  {blockThreads.map((d) => (
                    <article className="thread" key={d.id}>
                      {d.notes.map((n) => (
                        <div className="note" key={n.id}>
                          <strong>{n.author.name}</strong>
                          {n.position && (
                            <small>
                              {n.position.new_path || n.position.old_path}:
                              {n.position.new_line || n.position.old_line}
                            </small>
                          )}
                          <p>{n.body}</p>
                        </div>
                      ))}
                      <div className="thread-actions">
                        <button onClick={() => setReply(d.id)}>Ответить</button>
                        {d.notes.some((n) => n.resolvable) && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await api.resolve(project!.id, mr.iid, d.id, !d.notes[0].resolved);
                                setDiscussions(await api.discussions(project!.id, mr.iid));
                              })
                            }
                          >
                            {d.notes[0].resolved ? 'Открыть снова' : 'Решено'}
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
                <form
                  className="comment-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (busy || !body.trim() || !file || (!reply && changed.length)) return;
                    void run(async () => {
                      await api.comment(
                        project!.id,
                        mr.iid,
                        body,
                        reply,
                        reply
                          ? undefined
                          : {
                              path: filePath,
                              oldPath: file.oldPath,
                              line: discussionBlock.line,
                              side: discussionBlock.side,
                            },
                      );
                      setBody('');
                      setReply(undefined);
                      setDiscussions(await api.discussions(project!.id, mr.iid));
                    });
                  }}
                >
                  {reply && (
                    <small>
                      Ответ в обсуждение{' '}
                      <button type="button" onClick={() => setReply(undefined)}>
                        ×
                      </button>
                    </small>
                  )}
                  <textarea
                    placeholder="Написать комментарий…"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                  <button
                    className="primary"
                    disabled={busy || !body.trim() || (!reply && (!file || !!changed.length))}
                  >
                    Отправить комментарий
                  </button>
                </form>
              </aside>
            )}
          </div>
        </>
      )}
      <footer>
        <span className={busy ? 'activity busy' : 'activity'} />
        {busy
          ? message || 'Выполняется операция…'
          : message || (user ? 'Готово' : 'Нет подключения')}
        <span className="spacer" />
        {busy && (
          <button className="quiet cancel" onClick={() => void api.cancelOperation()}>
            Отменить загрузку
          </button>
        )}
        {workspace && (
          <span>
            {changed.length
              ? `${changed.length} файлов изменено · черновик сохраняется`
              : 'Нет локальных правок'}
          </span>
        )}
      </footer>
      {showSettings && (
        <div className="overlay">
          <form
            className="modal"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api.saveSettings(settings);
                setShowSettings(false);
                setMessage('Настройки сохранены. Для Java перезапустите сервис, открыв МР заново.');
              });
            }}
          >
            <h2>Настройки</h2>
            <p className="muted">
              Git должен быть установлен в системе. Java-сервис настраивается при первом
              подключении.
            </p>
            {(
              [
                ['authorName', 'Имя автора коммита'],
                ['authorEmail', 'Email автора коммита'],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  value={settings[key]}
                  onChange={(e) => setSettings({ ...settings, [key]: e.target.value })}
                />
              </label>
            ))}
            <label>
              JDK проекта по умолчанию
              <select
                disabled={jdkLoading}
                value={
                  jdks.some((jdk) => jdk.home === settings.projectJdk) ? settings.projectJdk : ''
                }
                onChange={async (e) => {
                  const value = e.target.value;
                  setJdkError('');
                  if (value !== 'add') {
                    setSettings({ ...settings, projectJdk: value });
                    return;
                  }
                  setJdkLoading(true);
                  try {
                    const jdk = await api.chooseJdk();
                    if (!jdk) return;
                    setJdks((current) =>
                      current.some(({ home }) => home === jdk.home) ? current : [...current, jdk],
                    );
                    setSettings(
                      (current) =>
                        current && {
                          ...current,
                          projectJdk: jdk.home,
                          manualJdks: [...new Set([...(current.manualJdks ?? []), jdk.home])],
                        },
                    );
                  } catch (error) {
                    setJdkError(String(error));
                  } finally {
                    setJdkLoading(false);
                  }
                }}
              >
                <option value="">{jdkLoading ? 'Поиск JDK…' : 'Автоматически'}</option>
                {jdks.map((jdk) => (
                  <option key={jdk.home} value={jdk.home}>
                    {[jdk.version, jdk.vendor, jdk.arch, jdk.home].filter(Boolean).join(' · ')}
                  </option>
                ))}
                <option value="add">Добавить JDK</option>
              </select>
            </label>
            {jdkError && <p role="alert">{jdkError}</p>}
            <p className="hint">
              Если автор не указан, используется глобальный Git config. Для приватных зависимостей
              используются ~/.m2/settings.xml и настройки Gradle.
            </p>
            <div className="modal-actions">
              <button type="button" onClick={() => setShowSettings(false)}>
                Закрыть
              </button>
              <button
                type="button"
                onClick={() =>
                  void run(async () => {
                    await flush();
                    await api.disconnect();
                    setUser(null);
                    setMr(undefined);
                    setWorkspace(undefined);
                    setShowSettings(false);
                  })
                }
              >
                Выйти
              </button>
              <button className="primary" disabled={busy}>
                Сохранить
              </button>
            </div>
          </form>
        </div>
      )}
      {description && (
        <DescriptionWindow details={description} onClose={() => setDescription(undefined)} />
      )}
      {sendDialog && (
        <div className="overlay">
          <form
            className="modal"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await flush();
                const previousCheck = checkingHead;
                setCheckingHead(workspace!.head);
                let result;
                try {
                  result = await api.send(workspace!.key, commit);
                } catch (error) {
                  setCheckingHead(previousCheck);
                  setWorkspace(await api.snapshot(workspace!.key));
                  throw error;
                }
                setCheckingHead(result.workspace.head);
                setWorkspace(undefined);
                setTimeout(() => setWorkspace(result.workspace), 0);
                setMessage(result.message);
                setSendDialog(false);
              });
            }}
          >
            <h2>Отправить правки</h2>
            <p className="muted">Один новый коммит в {mr?.source_branch}</p>
            <ul>
              {changed.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <label>
              Сообщение коммита
              <textarea value={commit} onChange={(e) => setCommit(e.target.value)} />
            </label>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={() => setSendDialog(false)}>
                Отмена
              </button>
              <button className="primary" disabled={busy || !commit.trim()}>
                Создать коммит и отправить
              </button>
            </div>
          </form>
        </div>
      )}
      {mergeDialog && (
        <div className="overlay">
          <div className="modal">
            <h2>Влить МР !{mr?.iid}?</h2>
            <p>
              {mr?.source_branch} → {mr?.target_branch}
            </p>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={squash}
                onChange={(e) => setSquash(e.target.checked)}
              />
              Squash commits
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={removeSource}
                onChange={(e) => setRemoveSource(e.target.checked)}
              />
              Удалить исходную ветку
            </label>
            <div className="modal-actions">
              <button disabled={busy} onClick={() => setMergeDialog(false)}>
                Отмена
              </button>
              <button className="primary" disabled={busy} onClick={() => action('merge')}>
                Подтвердить merge
              </button>
            </div>
          </div>
        </div>
      )}
      {trustDialog && (
        <div className="overlay">
          <div className="modal">
            <h2>Подключить Java-подсказки</h2>
            <p>
              При первом подключении приложение загрузит недостающие компоненты Java-сервиса. JDT LS
              импортирует Maven/Gradle-проект и загрузит зависимости. Импорт Gradle может выполнять
              код конфигурации сборки.
            </p>
            <p className="muted">
              Продолжайте, если доверяете проекту. Старый Lombok может ограничивать подсказки;
              редактирование останется доступным.
            </p>
            {busy && <p role="status">{message}</p>}
            {error && <p role="alert">{error}</p>}
            <div className="modal-actions">
              <button disabled={busy} onClick={() => setTrustDialog(false)}>
                Отмена
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await flush();
                    setMessage('Подготовка Java-сервиса…');
                    const result = await api.javaStart(workspace!.key);
                    setJavaReady(result.running);
                    setMessage(result.message);
                    setTrustDialog(false);
                  })
                }
              >
                Доверять и подключить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
