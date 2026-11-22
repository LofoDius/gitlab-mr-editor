import { spawn, type ChildProcess } from 'node:child_process';
import { readdir, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from 'vscode-jsonrpc/node';
import type { Settings } from '../shared/types.js';

export class JavaService {
  private child?: ChildProcess;
  private connection?: MessageConnection;
  constructor(private emit: (method: string, params: unknown) => void) {}
  async start(root: string, settings: Settings, metadata: string) {
    this.stop();
    if (!settings.jdtlsHome) throw new Error('Укажите каталог установленного JDT LS в настройках.');
    const plugins = await readdir(path.join(settings.jdtlsHome, 'plugins'));
    const launcher = plugins.find((p) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(p));
    if (!launcher) throw new Error('В каталоге JDT LS не найден launcher.');
    await mkdir(metadata, { recursive: true });
    const java = settings.javaHome
      ? path.join(settings.javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
      : 'java';
    const lombok = plugins.find((p) => /lombok.*\.jar$/.test(p));
    const args = [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dlog.protocol=false',
      '-Xmx1G',
      '--add-modules=ALL-SYSTEM',
      '--add-opens',
      'java.base/java.util=ALL-UNNAMED',
      '--add-opens',
      'java.base/java.lang=ALL-UNNAMED',
    ];
    if (lombok) args.push(`-javaagent:${path.join(settings.jdtlsHome, 'plugins', lombok)}`);
    const config =
      process.platform === 'darwin'
        ? process.arch === 'arm64'
          ? 'config_mac_arm'
          : 'config_mac'
        : process.platform === 'win32'
          ? 'config_win'
          : 'config_linux';
    await access(path.join(settings.jdtlsHome, config));
    args.push(
      '-jar',
      path.join(settings.jdtlsHome, 'plugins', launcher),
      '-configuration',
      path.join(settings.jdtlsHome, config),
      '-data',
      metadata,
    );
    const child = spawn(java, args, { cwd: root, stdio: 'pipe', windowsHide: true });
    this.child = child;
    child.stderr.on('data', () => {});
    child.on('error', (e) => this.emit('java/status', { message: e.message }));
    child.on('exit', () => {
      this.emit('java/status', { message: 'Java-сервис остановлен.' });
    });
    const connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    this.connection = connection;
    connection.onNotification((method, params) => this.emit(method, params));
    connection.onRequest('workspace/configuration', (params: any) =>
      params.items.map((item: any) => {
        const config = { java: this.config(settings) };
        return item.section
          ? (item.section.split('.').reduce((value: any, key: string) => value?.[key], config) ??
              null)
          : config;
      }),
    );
    connection.onRequest('client/registerCapability', () => null);
    connection.onRequest('window/workDoneProgress/create', () => null);
    connection.onRequest('workspace/applyEdit', () => ({
      applied: false,
      failureReason: 'Редактирование вне открытого файла не поддерживается.',
    }));
    connection.listen();
    const rootUri = pathToFileURL(root).href;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        connection.sendRequest('initialize', {
          processId: process.pid,
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: path.basename(root) }],
          capabilities: {
            workspace: { configuration: true, workspaceFolders: true },
            textDocument: {
              completion: { completionItem: { snippetSupport: true } },
              hover: { contentFormat: ['plaintext'] },
              publishDiagnostics: {},
            },
          },
          initializationOptions: { settings: { java: this.config(settings) } },
        }),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('JDT LS не запустился за 90 секунд. Проверьте Java runtime.')),
            90000,
          );
        }),
      ]);
      await connection.sendNotification('initialized', {});
    } catch (e) {
      this.stop();
      throw e;
    } finally {
      clearTimeout(timeout);
    }
    return {
      running: true,
      message: 'Java-сервис запущен. Импорт проекта и зависимостей может занять время.',
    };
  }
  private config(settings: Settings) {
    const runtimes = settings.projectJdks
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name, ...parts] = line.split('=');
        return { name: `JavaSE-${name.trim()}`, path: parts.join('=').trim() };
      });
    return {
      configuration: { runtimes, updateBuildConfiguration: 'automatic' },
      import: { maven: { enabled: true }, gradle: { enabled: true } },
      autobuild: { enabled: false },
      completion: { importOrder: ['java', 'javax', 'org', 'com'] },
    };
  }
  request(method: string, params: unknown) {
    if (
      ![
        'textDocument/completion',
        'completionItem/resolve',
        'textDocument/hover',
        'textDocument/signatureHelp',
        'textDocument/definition',
      ].includes(method)
    )
      throw new Error('LSP method запрещён.');
    if (!this.connection) throw new Error('Java-сервис не запущен.');
    return this.connection.sendRequest(method, params);
  }
  notify(method: string, params: unknown) {
    if (
      ![
        'textDocument/didOpen',
        'textDocument/didChange',
        'textDocument/didClose',
        'textDocument/didSave',
      ].includes(method)
    )
      throw new Error('LSP notification запрещён.');
    return this.connection?.sendNotification(method, params);
  }
  stop() {
    this.connection?.dispose();
    this.connection = undefined;
    this.child?.kill();
    this.child = undefined;
  }
}
