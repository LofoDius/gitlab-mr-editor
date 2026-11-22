import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { Discussion, MergeRequest, Project, Settings, User, Workspace } from '../shared/types';
const Editor = lazy(() => import('./Editor').then((module) => ({ default: module.Editor })));
import { FileTree } from './FileTree';

const api = window.api;
export function App() {
  const [settings, setSettings] = useState<Settings>();
  const [user, setUser] = useState<User | null>(null),
    [token, setToken] = useState('');
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const [projects, setProjects] = useState<Project[]>([]),
    [search, setSearch] = useState(''),
    [projectPage, setProjectPage] = useState(1),
    [selector, setSelector] = useState(false);
  const [project, setProject] = useState<Project>(),
    [mrs, setMrs] = useState<MergeRequest[]>([]),
    [mrPage, setMrPage] = useState(1),
    [filter, setFilter] = useState('opened');
  const [mr, setMr] = useState<MergeRequest>(),
    [workspace, setWorkspace] = useState<Workspace>(),
    [filePath, setFilePath] = useState('');
  const [showSettings, setShowSettings] = useState(false),
    [showDiscussions, setShowDiscussions] = useState(false),
    [discussions, setDiscussions] = useState<Discussion[]>([]);
  const [body, setBody] = useState(''),
    [reply, setReply] = useState<string>(),
    [line, setLine] = useState(1),
    [inline, setInline] = useState(false);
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
  useEffect(() => {
    if (!user) return;
    let active = true;
    const timer = setTimeout(() => {
      api
        .projects(search, 1)
        .then((rows) => {
          if (active) {
            setProjects(rows);
            setProjectPage(1);
          }
        })
        .catch((e) => active && setError(e.message));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [user, search]);
  const flush = async () => {
    await writes.current;
    if (writeError.current) throw writeError.current;
  };
  useEffect(() => {
    if (!user || !settings?.lastProject || project) return;
    void run(async () => {
      const saved = await api.project(settings.lastProject!);
      setProject(saved);
      await loadMrs(saved);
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
  const loadMrs = async (p: Project, state = filter, page = 1) => {
    const rows = await api.mrs(p.id, page, state);
    setMrs((old) => (page === 1 ? rows : [...old, ...rows]));
    setMrPage(page);
  };
  const selectProject = (p: Project) =>
    void run(async () => {
      await flush();
      setProject(p);
      setSelector(false);
      setMr(undefined);
      setWorkspace(undefined);
      setJavaReady(false);
      await api.javaStop();
      await loadMrs(p);
      if (settings) {
        const next = { ...settings, lastProject: p.id };
        setSettings(next);
        await api.saveSettings(next);
      }
    });
  const open = (item: MergeRequest) =>
    void run(async () => {
      await flush();
      setJavaReady(false);
      const current = await api.mr(project!.id, item.iid);
      const ws = await api.open(project!.id, item.iid);
      setMr(current);
      setWorkspace(ws);
      setFilePath(ws.files[0]?.path || '');
      setCommit(`Fix: ${current.title.replace(/^Draft:\s*/i, '')}`);
      setShowDiscussions(false);
      setInline(false);
      setReply(undefined);
    });
  const refreshMr = async () => {
    if (project && mr) {
      setMr(await api.mr(project.id, mr.iid));
      if (showDiscussions) setDiscussions(await api.discussions(project.id, mr.iid));
    }
  };
  const action = (name: string) =>
    void run(async () => {
      await api.action(project!.id, mr!.iid, name, mr!.sha, { squash, removeSource });
      setMergeDialog(false);
      await refreshMr();
      setMessage('Действие выполнено.');
    });
  const file = workspace?.files.find((f) => f.path === filePath);
  const changed = workspace
    ? Object.keys(workspace.drafts).filter(
        (p) => workspace.drafts[p] !== workspace.files.find((f) => f.path === p)?.after,
      )
    : [];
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
          <div className="project-control">
            <button onClick={() => setSelector(!selector)}>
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
                  {[...projects]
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
                  {!projects.length && <p>Проекты не найдены</p>}
                  <button
                    onClick={() =>
                      void run(async () => {
                        const rows = await api.projects(search, projectPage + 1);
                        setProjects((old) => [
                          ...new Map([...old, ...rows].map((p) => [p.id, p])).values(),
                        ]);
                        setProjectPage(projectPage + 1);
                      })
                    }
                  >
                    Загрузить ещё
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="spacer" />
        <span className="muted">{user?.name}</span>
        {user && (
          <button className="quiet" onClick={() => setShowSettings(true)}>
            Настройки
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
          <div className="list-heading">
            <div>
              <div className="eyebrow">
                {project?.path_with_namespace || 'РАБОЧЕЕ ПРОСТРАНСТВО'}
              </div>
              <h1>Merge requests</h1>
              <p className="muted">Небольшие правки без лишних действий.</p>
            </div>
            {project && (
              <>
                <select
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    void run(() => loadMrs(project, e.target.value));
                  }}
                >
                  <option value="opened">Открытые</option>
                  <option value="merged">Влитые</option>
                  <option value="closed">Закрытые</option>
                  <option value="all">Все</option>
                </select>
                <button disabled={busy} onClick={() => void run(() => loadMrs(project))}>
                  Обновить
                </button>
              </>
            )}
          </div>
          {!project ? (
            <div className="empty">
              <span>⌘</span>
              <h2>Выберите проект</h2>
              <p>Найдите его в селекторе сверху слева.</p>
              <button onClick={() => setSelector(true)}>Открыть проекты</button>
            </div>
          ) : (
            <div className="mr-list">
              {mrs.map((item) => (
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
              {!mrs.length && <div className="empty">МРов в этом списке нет.</div>}
              <button
                disabled={busy}
                onClick={() => void run(() => loadMrs(project, filter, mrPage + 1))}
              >
                Загрузить ещё
              </button>
            </div>
          )}
        </main>
      ) : (
        <>
          <section className="mr-header">
            <button
              className="quiet"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await flush();
                  setMr(undefined);
                  setWorkspace(undefined);
                  setJavaReady(false);
                  await api.javaStop();
                  await loadMrs(project!);
                })
              }
            >
              ← Все МРы
            </button>
            <div className="mr-title">
              <h2>{mr.title}</h2>
              <div className="muted">
                !{mr.iid} · {mr.source_branch} → {mr.target_branch} · {mr.state}
              </div>
            </div>
            <button disabled={busy} onClick={() => void run(refreshMr)}>
              Обновить
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await flush();
                  setDiscussions(await api.discussions(project!.id, mr.iid));
                  setShowDiscussions(!showDiscussions);
                })
              }
            >
              Обсуждения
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
            <span className="muted">{mr.detailed_merge_status}</span>
            <span className="spacer" />
            {mr.state === 'opened' && (
              <>
                <button disabled={busy} onClick={() => action('approve')}>
                  Approve
                </button>
                <button disabled={busy} onClick={() => action('unapprove')}>
                  Снять approve
                </button>
                <button disabled={busy} onClick={() => action(mr.draft ? 'ready' : 'draft')}>
                  {mr.draft ? 'Ready' : 'В draft'}
                </button>
                <button disabled={busy} onClick={() => action('close')}>
                  Закрыть
                </button>
                <button
                  disabled={
                    busy || !!changed.length || mr.draft || mr.detailed_merge_status !== 'mergeable'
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
                  onSelect={(f) =>
                    void run(async () => {
                      await flush();
                      setFilePath(f.path);
                      setLine(1);
                    })
                  }
                />
              )}
              <div className="spacer" />
              <button disabled={busy || javaReady} onClick={() => setTrustDialog(true)}>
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
            <section className="code-panel">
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
                <span className="muted">Было → Стало</span>
              </div>
              {file && workspace ? (
                file.binary || file.special ? (
                  <div className="empty">
                    Бинарный файл, symlink или submodule · просмотр недоступен
                  </div>
                ) : (
                  <Suspense fallback={<div className="empty">Загрузка редактора…</div>}>
                    <Editor
                      key={`${workspace.head}:${file.path}`}
                      file={file}
                      value={workspace.drafts[file.path] ?? file.after}
                      workspaceKey={workspace.key}
                      javaReady={javaReady}
                      pending={workspace.pending || busy}
                      onChange={change}
                      onLine={setLine}
                    />
                  </Suspense>
                )
              ) : (
                <div className="empty">Нет изменений для просмотра</div>
              )}
            </section>
            {showDiscussions && (
              <aside className="discussions">
                <div className="panel-label">
                  ОБСУЖДЕНИЯ
                  <button className="quiet" onClick={() => setShowDiscussions(false)}>
                    ×
                  </button>
                </div>
                <div className="threads">
                  {discussions.map((d) => (
                    <article className="thread" key={d.id}>
                      {d.notes
                        .filter((n) => !n.system)
                        .map((n) => (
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
                        <button
                          onClick={() => {
                            setReply(d.id);
                            setInline(false);
                          }}
                        >
                          Ответить
                        </button>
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
                    void run(async () => {
                      await api.comment(
                        project!.id,
                        mr.iid,
                        body,
                        reply,
                        inline ? { path: filePath, line } : undefined,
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
                  {!reply && (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={inline}
                        disabled={!!changed.length || !file}
                        onChange={(e) => setInline(e.target.checked)}
                      />
                      К строке {line} текущего файла
                    </label>
                  )}
                  <button className="primary" disabled={busy || !body.trim()}>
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
            <p className="muted">Git и Java должны быть установлены в системе.</p>
            {(
              [
                ['authorName', 'Имя автора коммита'],
                ['authorEmail', 'Email автора коммита'],
                ['javaHome', 'JAVA_HOME для JDT LS'],
                ['jdtlsHome', 'Каталог Eclipse JDT LS'],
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
              JDK проектов · по строке на версию
              <textarea
                placeholder={
                  '1.8=/Library/Java/JavaVirtualMachines/jdk8/Contents/Home\n17=/path/to/jdk17\n21=/path/to/jdk21'
                }
                value={settings.projectJdks}
                onChange={(e) => setSettings({ ...settings, projectJdks: e.target.value })}
              />
            </label>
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
      {sendDialog && (
        <div className="overlay">
          <form
            className="modal"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await flush();
                let result;
                try {
                  result = await api.send(workspace!.key, commit);
                } catch (error) {
                  setWorkspace(await api.snapshot(workspace!.key));
                  throw error;
                }
                setWorkspace(undefined);
                setTimeout(() => setWorkspace(result.workspace), 0);
                setMessage(result.message);
                setSendDialog(false);
                await refreshMr();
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
              JDT LS импортирует Maven/Gradle-проект и загрузит зависимости. Импорт Gradle может
              выполнять код конфигурации сборки.
            </p>
            <p className="muted">
              Продолжайте, если доверяете проекту. Старый Lombok может ограничивать подсказки;
              редактирование останется доступным.
            </p>
            <div className="modal-actions">
              <button onClick={() => setTrustDialog(false)}>Отмена</button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await flush();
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
