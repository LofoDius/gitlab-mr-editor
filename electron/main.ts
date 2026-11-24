import { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell } from 'electron';
import { Store } from './store.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { GitLab, cancelGitLabReads } from './gitlab.js';
import { Workspaces } from './workspace.js';
import { discoverJdks, inspectJdk, JavaTools } from './java-tools.js';
import { JavaService } from './java.js';
import { prepareAskpass, cancelGitFetch } from './git.js';
import type { ResolveConflicts } from './conflicts.js';
import type { Connection, MrDescription, Settings, Status } from '../shared/types.js';

let window: BrowserWindow;
let conflictDialog:
  | {
      window: BrowserWindow;
      details: Parameters<ResolveConflicts>[0];
      submit: (resolutions: unknown) => Promise<void>;
    }
  | undefined;
let descriptionWindow: { window: BrowserWindow; details: Promise<MrDescription> } | undefined;
let allowClose = false;
let api: GitLab | undefined, workspaces: Workspaces | undefined;
if (process.env.MR_EDITOR_TEST_DATA) app.setPath('userData', process.env.MR_EDITOR_TEST_DATA);
const store = new Store<{ settings: Settings; secret: string }>(
  path.join(app.getPath('userData'), 'settings.json'),
  {
    settings: {
      server: 'https://gitlab.com',
      caFile: '',
      authorName: '',
      authorEmail: '',
      javaHome: '',
      jdtlsHome: '',
      projectJdks: '',
    },
    secret: '',
  },
);
const status = (message: string) =>
  window?.webContents.send('status', { scope: 'operation', message } satisfies Status);
const java = new JavaService(
  (method, params) => window?.webContents.send('lsp-event', { method, params }),
  new JavaTools(path.join(app.getPath('userData'), 'java-tools'), status),
);
const integer = (n: unknown) => {
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw new Error('Недопустимый ID.');
  return n as number;
};
const string = (s: unknown, max = 10000) => {
  if (typeof s !== 'string' || s.length > max) throw new Error('Недопустимая строка.');
  return s;
};
function services() {
  if (!api || !workspaces) throw new Error('Сначала подключитесь к GitLab.');
  return { api, ws: workspaces };
}
async function connect(connection: Connection, save: boolean) {
  string(connection.server);
  string(connection.token);
  if (!connection.token.trim()) throw new Error('Введите access token.');
  if (connection.caFile) string(connection.caFile);
  const client = new GitLab(connection),
    user = await client.user();
  if (save) {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error('Хранилище секретов системы недоступно.');
    store.set('secret', safeStorage.encryptString(connection.token).toString('base64'));
    store.set('settings', {
      ...store.get('settings'),
      server: connection.server,
      caFile: connection.caFile || '',
    });
  }
  java.stop();
  api = client;
  workspaces = new Workspaces(
    path.join(app.getPath('userData'), 'workspaces'),
    client,
    () => store.get('settings'),
    status,
  );
  return user;
}
function loadRenderer(target: BrowserWindow, view?: 'conflicts' | 'description') {
  if (process.env.MR_EDITOR_DEV === '1')
    return target.loadURL(`http://127.0.0.1:5173${view ? `/?${view}=1` : ''}`);
  return target.loadFile(path.join(__dirname, '../../dist/index.html'), {
    query: view ? { [view]: '1' } : undefined,
  });
}
async function openDescription(id: number, iid: number, projectPath: string) {
  if (descriptionWindow) {
    descriptionWindow.window.focus();
    return;
  }
  const client = services().api;
  const child = new BrowserWindow({
    parent: window,
    modal: true,
    show: false,
    width: 840,
    height: 650,
    title: `Описание МРа !${iid}`,
    backgroundColor: '#151820',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const details = async (): Promise<MrDescription> => {
    const mr = await client.mr(id, iid);
    const markdown = mr.description ?? '';
    const projectUrl = `${client.connection.server}/${projectPath.split('/').map(encodeURIComponent).join('/')}/`;
    const description = { title: mr.title, markdown, mrUrl: mr.web_url, projectUrl };
    if (!markdown.trim()) return description;
    try {
      const { html } = await client.markdown(markdown, projectPath);
      if (typeof html !== 'string') throw new Error('GitLab вернул некорректное описание.');
      return { ...description, html };
    } catch (error) {
      return { ...description, error: error instanceof Error ? error.message : String(error) };
    }
  };
  descriptionWindow = { window: child, details: details() };
  // The renderer may request the details after the API request has already failed.
  void descriptionWindow.details.catch(() => {});
  child.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  child.webContents.on('will-navigate', (event) => event.preventDefault());
  child.once('ready-to-show', () => child.show());
  child.once('closed', () => {
    descriptionWindow = undefined;
  });
  await loadRenderer(child, 'description').catch((error) => {
    if (!child.isDestroyed()) child.destroy();
    if (!window.isDestroyed()) throw error;
  });
}
const resolveConflicts: ResolveConflicts = (details, apply) =>
  new Promise((resolve, reject) => {
    if (conflictDialog) throw new Error('Окно разрешения конфликтов уже открыто.');
    const { width, height } = screen.getDisplayMatching(window.getBounds()).workAreaSize;
    const child = new BrowserWindow({
      parent: window,
      modal: true,
      show: false,
      width: Math.min(1480, width),
      height: Math.min(900, height),
      minWidth: Math.min(950, width),
      minHeight: Math.min(580, height),
      title: 'Разрешение конфликтов',
      backgroundColor: '#151820',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    let saving = false;
    let result: Awaited<ReturnType<typeof apply>> | null = null;
    conflictDialog = {
      window: child,
      details,
      submit: async (choices) => {
        if (saving) throw new Error('Решения уже отправляются.');
        saving = true;
        try {
          result = await apply(choices);
        } finally {
          saving = false;
        }
        child.close();
      },
    };
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.once('ready-to-show', () => child.show());
    child.on('close', (event) => {
      if (saving) event.preventDefault();
    });
    child.once('closed', () => {
      conflictDialog = undefined;
      resolve(result);
    });
    void loadRenderer(child, 'conflicts').catch((error) => {
      reject(error);
      child.destroy();
    });
  });
function register() {
  ipcMain.handle('descriptionDetails', (event) => {
    if (
      !descriptionWindow ||
      event.sender !== descriptionWindow.window.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Недоверенный IPC sender.');
    return descriptionWindow.details;
  });
  const currentDialog = (event: Electron.IpcMainInvokeEvent) => {
    const dialog = conflictDialog;
    if (
      !dialog ||
      event.sender !== dialog.window.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Недоверенный IPC sender.');
    return dialog;
  };
  ipcMain.handle('conflictDetails', (event) => currentDialog(event).details);
  ipcMain.handle('submitConflicts', (event, choices: unknown) =>
    currentDialog(event).submit(choices),
  );
  ipcMain.handle('closeConflicts', (event) => currentDialog(event).window.close());
  const handlers: Record<string, (...args: any[]) => any> = {
    settings: () => store.get('settings'),
    closeReady: () => {
      if (workspaces?.isBusy())
        throw new Error('Дождитесь завершения Git-операции перед закрытием.');
      allowClose = true;
      window.close();
    },
    cancelOperation: () => {
      cancelGitFetch();
      cancelGitLabReads();
    },
    connect: (c: Connection) => connect(c, true),
    restore: async () => {
      const secret = store.get('secret');
      if (!secret) return null;
      return connect(
        {
          ...store.get('settings'),
          token: safeStorage.decryptString(Buffer.from(secret, 'base64')),
        },
        false,
      );
    },
    disconnect: () => {
      java.stop();
      api = undefined;
      workspaces = undefined;
      store.set('secret', '');
    },
    listJdks: () => discoverJdks(store.get('settings')),
    chooseJdk: async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Добавить JDK',
        properties: ['openDirectory', 'treatPackageAsDirectory'],
      });
      if (canceled) return null;
      const jdk = await inspectJdk(filePaths[0]);
      if (!jdk) throw new Error('Выберите каталог JDK с java и javac.');
      return jdk;
    },
    saveSettings: (s: Settings) => {
      if (s.projectJdk !== undefined) string(s.projectJdk);
      if (s.manualJdks !== undefined) {
        if (!Array.isArray(s.manualJdks)) throw new Error('Недопустимый список JDK.');
        s.manualJdks.forEach((home) => string(home));
      }
      for (const key of [
        'server',
        'caFile',
        'authorName',
        'authorEmail',
        'javaHome',
        'jdtlsHome',
        'projectJdks',
      ] as const)
        string(s[key]);
      store.set('settings', {
        ...s,
        server: store.get('settings').server,
        caFile: store.get('settings').caFile,
      });
    },
    projects: (search: string, page: number) =>
      services().api.projects(string(search, 500), integer(page)),
    project: (id: number) => services().api.project(integer(id)),
    mrs: (id: number, page: number, state: string) => {
      if (!['opened', 'closed', 'merged', 'all'].includes(state))
        throw new Error('Недопустимое состояние.');
      return services().api.mrs(integer(id), integer(page), state);
    },
    mr: (id: number, iid: number) => services().api.review(integer(id), integer(iid)),
    preloadProject: async (id: number) => {
      await services().ws.preload(integer(id));
    },
    open: async (id: number, iid: number) => {
      java.stop();
      return services().ws.open(integer(id), integer(iid));
    },
    snapshot: (key: string) => services().ws.snapshot(string(key)),
    draft: (key: string, filename: string, content: string) =>
      services().ws.draft(string(key), string(filename), string(content, 8 * 1024 * 1024)),
    discard: (key: string) => services().ws.discard(string(key)),
    send: (key: string, message: string) => services().ws.send(string(key), string(message)),
    refreshTarget: (key: string) => services().ws.refreshTarget(string(key)),
    mergeTarget: (key: string) => services().ws.mergeTarget(string(key), resolveConflicts),
    openConflict: (key: string) => services().ws.mergeTarget(string(key), resolveConflicts, true),
    openDescription: (id: number, iid: number, projectPath: string) =>
      openDescription(integer(id), integer(iid), string(projectPath)),
    discussions: (id: number, iid: number) => services().api.discussions(integer(id), integer(iid)),
    comment: async (
      id: number,
      iid: number,
      body: string,
      discussion?: string,
      position?: { path: string; line: number },
    ) => {
      const client = services().api,
        prefix = `/projects/${integer(id)}/merge_requests/${integer(iid)}`;
      const payload: Record<string, unknown> = { body: string(body, 100000) };
      if (position) {
        const mr = await client.mr(id, iid);
        if (!mr.diff_refs) throw new Error('Diff ещё не готов.');
        payload.position = {
          position_type: 'text',
          base_sha: mr.diff_refs.base_sha,
          start_sha: mr.diff_refs.start_sha,
          head_sha: mr.diff_refs.head_sha,
          old_path: string(position.path),
          new_path: position.path,
          new_line: integer(position.line),
        };
      }
      await client.request(
        discussion
          ? `${prefix}/discussions/${encodeURIComponent(string(discussion))}/notes`
          : `${prefix}/discussions`,
        'POST',
        payload,
      );
    },
    resolve: (id: number, iid: number, discussion: string, resolved: boolean) =>
      services().api.request(
        `/projects/${integer(id)}/merge_requests/${integer(iid)}/discussions/${encodeURIComponent(string(discussion))}`,
        'PUT',
        { resolved: !!resolved },
      ),
    action: async (
      id: number,
      iid: number,
      action: string,
      sha: string,
      options: { squash?: boolean; removeSource?: boolean } = {},
    ) => {
      const client = services().api,
        prefix = `/projects/${integer(id)}/merge_requests/${integer(iid)}`;
      string(sha, 64);
      const current = await client.mr(id, iid);
      if (current.sha !== sha) throw new Error('МР изменился. Обновите данные перед действием.');
      if (['approve', 'unapprove'].includes(action))
        return client.request(`${prefix}/${action}`, 'POST', { sha });
      if (action === 'merge')
        return client.request(`${prefix}/merge`, 'PUT', {
          sha,
          squash: !!options.squash,
          should_remove_source_branch: !!options.removeSource,
        });
      if (action === 'close' || action === 'reopen')
        return client.request(prefix, 'PUT', { state_event: action });
      if (action === 'ready' || action === 'draft') {
        const title = current.title.replace(/^(?:Draft:|WIP:)\s*/i, '');
        return client.request(prefix, 'PUT', {
          title: action === 'draft' ? `Draft: ${title}` : title,
        });
      }
      throw new Error('Неизвестное действие.');
    },
    javaStart: async (key: string) => {
      const { ws } = services();
      string(key);
      await ws.trust(key);
      return java.start(ws.tree(key), store.get('settings'), path.join(ws.directory(key), 'java'));
    },
    javaStop: () => java.stop(),
    lsp: (method: string, params: unknown) => java.request(string(method), params),
    lspNotify: (method: string, params: unknown) => java.notify(string(method), params),
    documentUri: (key: string, filename: string) =>
      services().ws.uri(string(key), string(filename)),
    readCode: async (key: string, uri: string) => {
      const ws = services().ws;
      string(key);
      string(uri);
      const relative = path.relative(ws.tree(key), fileURLToPath(uri)).split(path.sep).join('/');
      const filename = await ws.file(key, relative);
      if ((await stat(filename)).size > 8 * 1024 * 1024) throw new Error('Файл слишком большой.');
      return readFile(filename, 'utf8');
    },
  };
  for (const [name, handler] of Object.entries(handlers))
    ipcMain.handle(name, async (event, ...args) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
        throw new Error('Недоверенный IPC sender.');
      return handler(...args);
    });
}
app.whenReady().then(async () => {
  if (!app.isPackaged) {
    app.dock?.setIcon(path.join(app.getAppPath(), 'assets/mr-editor-icon.png'));
  }
  await prepareAskpass(path.join(app.getPath('userData'), 'helpers'));
  register();
  window = new BrowserWindow({
    show: !process.env.MR_EDITOR_TEST_DATA,
    width: 1500,
    height: 950,
    minWidth: 1000,
    minHeight: 650,
    title: 'MR Editor',
    backgroundColor: '#151820',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('close', (event) => {
    if (!allowClose && !window.webContents.isDestroyed()) {
      event.preventDefault();
      window.webContents.send('before-close');
    }
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  await loadRenderer(window);
});
app.on('window-all-closed', () => {
  java.stop();
  app.quit();
});
