import { spawn, type ChildProcess } from 'node:child_process';
import { readdir, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from 'vscode-jsonrpc/node';
import { JavaTools, resolveJavaRuntimes, findServerConfig } from './java-tools.js';
import type { Settings } from '../shared/types.js';

async function findLombok(serverHome: string) {
  if (!path.isAbsolute(serverHome)) return undefined;
  const directory = path.join(serverHome, 'plugins');
  const plugins = await readdir(directory).catch(() => []);
  const jar = plugins.find((file) => /lombok.*\.jar$/.test(file));
  return jar ? path.join(directory, jar) : undefined;
}

export class JavaService {
  private child?: ChildProcess;
  private connection?: MessageConnection;
  private generation = 0;
  constructor(
    private emit: (method: string, params: unknown) => void,
    private tools: JavaTools,
  ) {}
  async start(root: string, settings: Settings, metadata: string) {
    this.stop();
    const generation = this.generation;
    const { jdks, runtimes } = await resolveJavaRuntimes(settings);
    const [serverHome, java] = await Promise.all([this.tools.server(), this.tools.runtime(jdks)]);
    const plugins = await readdir(path.join(serverHome, 'plugins'));
    const launcher = plugins.find((p) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(p));
    if (!launcher) throw new Error('В каталоге JDT LS не найден launcher.');
    const configuration = path.join(metadata, 'configuration', path.basename(serverHome));
    await mkdir(configuration, { recursive: true });
    const sharedConfiguration = await findServerConfig(serverHome);
    let lombokError: string | undefined;
    const lombok =
      (await findLombok(serverHome)) ??
      (await findLombok(settings.jdtlsHome)) ??
      (await this.tools.lombok().catch((error: Error) => {
        lombokError = error.message;
        return undefined;
      }));
    if (generation !== this.generation) throw new Error('Запуск Java-сервиса отменён.');
    const javaConfig = this.config(runtimes);
    const args = [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dlog.protocol=false',
      '-Dosgi.checkConfiguration=true',
      `-Dosgi.sharedConfiguration.area=${pathToFileURL(sharedConfiguration).href}`,
      '-Dosgi.sharedConfiguration.area.readOnly=true',
      '-Dosgi.configuration.cascaded=true',
      '-Xmx1G',
      '--add-modules=ALL-SYSTEM',
      '--add-opens',
      'java.base/java.util=ALL-UNNAMED',
      '--add-opens',
      'java.base/java.lang=ALL-UNNAMED',
    ];
    if (lombok) args.push(`-javaagent:${lombok}`);
    args.push(
      '-jar',
      path.join(serverHome, 'plugins', launcher),
      '-configuration',
      configuration,
      '-data',
      metadata,
    );
    const child = spawn(java, args, { cwd: root, stdio: 'pipe', windowsHide: true });
    this.child = child;
    child.stderr.on('data', () => {});
    child.on('error', (e) => this.emit('java/status', { message: e.message }));
    child.on('exit', () => {
      if (this.child === child) this.emit('java/status', { message: 'Java-сервис остановлен.' });
    });
    const connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    this.connection = connection;
    connection.onNotification((method, params) => this.emit(method, params));
    connection.onRequest('workspace/configuration', (params: any) =>
      params.items.map((item: any) => {
        const config = { java: javaConfig };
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
          initializationOptions: { settings: { java: javaConfig } },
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
      if (generation === this.generation) this.stop();
      throw e;
    } finally {
      clearTimeout(timeout);
    }
    return {
      running: true,
      message: lombokError
        ? `Java-сервис запущен без Lombok. ${lombokError}`
        : 'Java-сервис запущен. Импорт проекта и зависимостей может занять время.',
    };
  }
  private config(runtimes: Awaited<ReturnType<typeof resolveJavaRuntimes>>['runtimes']) {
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
    this.generation++;
    this.connection?.dispose();
    this.connection = undefined;
    this.child?.kill();
    this.child = undefined;
  }
}
