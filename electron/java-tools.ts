import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Jdk, Settings } from '../shared/types.js';

const exec = promisify(execFile);
const serverVersion = '1.61.0';
const minimumJava = 21;
const lombokVersion = '1.18.46';
const lombokChecksum = '01f7b1a015e33e2b62d5f5f37053306357ab1415fd181fcba7794f5d198c1126';
const serverArchive = `jdt-language-server-${serverVersion}-202609031315.tar.gz`;
const serverUrls = [
  `https://download.eclipse.org/jdtls/milestones/${serverVersion}/${serverArchive}`,
  `https://nue.de.distfiles.macports.org/jdtls/${serverArchive}`,
];
export const javaExecutable = process.platform === 'win32' ? 'java.exe' : 'java';

export async function inspectJdk(directory: string): Promise<Jdk | null> {
  if (!path.isAbsolute(directory)) return null;
  for (const candidate of [directory, path.join(directory, 'Contents', 'Home')]) {
    try {
      const home = await realpath(candidate);
      const release = await readFile(path.join(home, 'release'), 'utf8');
      const version = release.match(/^JAVA_VERSION="([^"]+)"/m)?.[1];
      const major = Number(version?.match(/^(?:1\.)?(\d+)/)?.[1]);
      if (!version || major < 8 || !Number.isInteger(major)) continue;
      await access(path.join(home, 'bin', javaExecutable), constants.X_OK);
      await access(
        path.join(home, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac'),
        constants.X_OK,
      );
      return {
        home,
        version,
        major,
        vendor: release.match(/^IMPLEMENTOR="([^"]+)"/m)?.[1],
        arch: release.match(/^OS_ARCH="([^"]+)"/m)?.[1],
      };
    } catch {
      // A candidate can be missing or point at a JRE.
    }
  }
  return null;
}

export async function discoverJdks(settings: Settings): Promise<Jdk[]> {
  const home = os.homedir();
  const roots = [
    path.join(home, 'Library/Java/JavaVirtualMachines'),
    '/Library/Java/JavaVirtualMachines',
    '/opt/homebrew/opt',
    '/usr/local/opt',
    path.join(home, '.sdkman/candidates/java'),
    path.join(home, '.asdf/installs/java'),
    path.join(home, '.local/share/mise/installs/java'),
    '/usr/lib/jvm',
  ];
  if (process.env.ProgramFiles) roots.push(path.join(process.env.ProgramFiles, 'Java'));
  const directories = await Promise.all(
    roots.map(async (root) => {
      const entries = await readdir(root).catch(() => []);
      return entries
        .filter((entry) => !root.endsWith('/opt') || /^openjdk(?:@\d+)?$/.test(entry))
        .map((entry) =>
          root.endsWith('/opt')
            ? path.join(root, entry, 'libexec', 'openjdk.jdk')
            : path.join(root, entry),
        );
    }),
  );
  const candidates = [
    ...(settings.manualJdks ?? []),
    settings.javaHome,
    ...settings.projectJdks.split('\n').map((line) => line.slice(line.indexOf('=') + 1).trim()),
    process.env.JAVA_HOME ?? '',
    ...directories.flat(),
    ...(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter(path.isAbsolute)
      .map((bin) => path.dirname(bin)),
  ];
  const jdks = await Promise.all(candidates.filter(Boolean).map(inspectJdk));
  return [...new Map(jdks.flatMap((jdk) => (jdk ? [[jdk.home, jdk] as const] : []))).values()].sort(
    (a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }),
  );
}

export async function resolveJavaRuntimes(settings: Settings) {
  const jdks = await discoverJdks(settings);
  const selected = jdks.find((jdk) => jdk.home === settings.projectJdk);
  const legacy = new Map(
    settings.projectJdks
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => {
        const equals = line.indexOf('=');
        return [
          Number(line.slice(0, equals).trim().replace(/^1\./, '')),
          line.slice(equals + 1).trim(),
        ];
      }),
  );
  const runtimes = await Promise.all(
    [...new Set(jdks.map((jdk) => jdk.major))].map(async (major) => {
      const previous = await inspectJdk(legacy.get(major) ?? '');
      const choice =
        selected?.major === major
          ? selected
          : previous?.major === major
            ? previous
            : jdks.find((jdk) => jdk.major === major)!;
      return {
        name: `JavaSE-${major === 8 ? '1.8' : major}`,
        path: choice.home,
        ...(choice.home === selected?.home ? { default: true } : {}),
      };
    }),
  );
  return { jdks, runtimes };
}

async function download(url: string, signal = AbortSignal.timeout(30_000)) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body)
    throw new Error(`HTTP ${response.status}: ${new URL(url).hostname}`);
  return response;
}

async function downloadArchive(url: string, archive: string, checksum: string) {
  const controller = new AbortController();
  const idle = setTimeout(() => controller.abort(), 20_000);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]);
  try {
    const response = await download(url, signal);
    idle.refresh();
    const hash = createHash('sha256');
    await pipeline(
      Readable.fromWeb(response.body! as import('node:stream/web').ReadableStream<Uint8Array>),
      new Transform({
        transform(chunk, _encoding, callback) {
          idle.refresh();
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(archive),
    );
    if (hash.digest('hex') !== checksum.toLowerCase())
      throw new Error('Контрольная сумма архива не совпала.');
  } finally {
    clearTimeout(idle);
  }
}

export class JavaTools {
  private installs = new Map<string, Promise<string>>();

  constructor(
    private directory: string,
    private status: (message: string) => void,
  ) {}

  server() {
    return this.install(
      `jdtls-${serverVersion}`,
      async () => ({
        urls: serverUrls,
        checksum: '338e7e73d61836651ba2453919a0d34fa763eb4e7c03342092309bffb8934c64',
      }),
      async (directory) => {
        const plugins = await readdir(path.join(directory, 'plugins'));
        if (!plugins.some((file) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(file)))
          throw new Error('В архиве отсутствует launcher JDT LS.');
        await findServerConfig(directory);
      },
    );
  }

  async lombok() {
    const name = `lombok-${lombokVersion}`;
    const directory = await this.install(
      name,
      async () => ({
        urls: [
          `https://repo.maven.apache.org/maven2/org/projectlombok/lombok/${lombokVersion}/${name}.jar`,
        ],
        checksum: lombokChecksum,
      }),
      async (directory) => {
        const jar = await readFile(path.join(directory, 'lombok.jar'));
        if (createHash('sha256').update(jar).digest('hex') !== lombokChecksum)
          throw new Error('Контрольная сумма Lombok не совпала.');
      },
      'jar',
    );
    return path.join(directory, 'lombok.jar');
  }

  async runtime(jdks: Jdk[]) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
    const aliases = arch === 'aarch64' ? ['aarch64', 'arm64'] : ['x86_64', 'amd64', 'x64'];
    const local =
      jdks.find((jdk) => jdk.major === minimumJava && (!jdk.arch || aliases.includes(jdk.arch))) ??
      jdks.find((jdk) => jdk.major > minimumJava && (!jdk.arch || aliases.includes(jdk.arch)));
    if (local) return path.join(local.home, 'bin', javaExecutable);

    const platform = process.platform === 'darwin' ? 'mac' : process.platform;
    if (!['mac', 'linux', 'win32'].includes(platform) || !['arm64', 'x64'].includes(process.arch))
      throw new Error('Автоматическая установка Java для этой платформы недоступна.');
    const osName = platform === 'win32' ? 'windows' : platform;
    const javaRoot = path.join('runtime', platform === 'mac' ? 'Contents/Home' : '');
    const location = await this.install(
      `temurin-${minimumJava}-${osName}-${arch}`,
      async () => {
        const endpoint = `https://api.adoptium.net/v3/assets/latest/${minimumJava}/hotspot?architecture=${arch}&image_type=jre&os=${osName}`;
        const releases = (await (await download(endpoint)).json()) as Array<{
          binary: { package: { link: string; checksum: string } };
        }>;
        const asset = releases[0]?.binary.package;
        if (!asset || new URL(asset.link).origin !== 'https://github.com')
          throw new Error('Adoptium не вернул архив Java.');
        return { urls: [asset.link], checksum: asset.checksum };
      },
      async (directory) => {
        await access(path.join(directory, javaRoot, 'bin', javaExecutable), constants.X_OK);
      },
      'runtime',
    );
    return path.join(location, javaRoot, 'bin', javaExecutable);
  }

  private async install(
    name: string,
    asset: () => Promise<{ urls: string[]; checksum: string }>,
    validate: (directory: string) => Promise<void>,
    format: 'tar' | 'runtime' | 'jar' = 'tar',
  ) {
    const current = this.installs.get(name);
    if (current) return current;
    const installation = this.extract(name, asset, validate, format);
    this.installs.set(name, installation);
    try {
      return await installation;
    } finally {
      this.installs.delete(name);
    }
  }

  private async extract(
    name: string,
    asset: () => Promise<{ urls: string[]; checksum: string }>,
    validate: (directory: string) => Promise<void>,
    format: 'tar' | 'runtime' | 'jar',
  ) {
    const destination = path.join(this.directory, name);
    if (
      await validate(destination).then(
        () => true,
        () => false,
      )
    )
      return destination;
    this.status(`Загрузка ${name}…`);
    await mkdir(this.directory, { recursive: true });
    const temporary = await mkdtemp(path.join(this.directory, '.install-'));
    try {
      const { urls, checksum } = await asset();
      const archive = path.join(temporary, 'archive');
      const extracted = path.join(temporary, 'extracted');
      for (const [index, url] of urls.entries()) {
        try {
          await downloadArchive(url, archive, checksum);
          break;
        } catch (error) {
          if (index === urls.length - 1)
            throw new Error(`${new URL(url).hostname}: ${(error as Error).message}`);
          this.status(`Загрузка ${name} с зеркала…`);
        }
      }
      await mkdir(extracted);
      if (format === 'jar') await rename(archive, path.join(extracted, 'lombok.jar'));
      else await exec('tar', ['-xf', archive, '-C', extracted], { timeout: 60_000 });
      if (format === 'runtime') {
        const roots = (await readdir(extracted, { withFileTypes: true })).filter((entry) =>
          entry.isDirectory(),
        );
        if (roots.length !== 1) throw new Error('Не удалось определить каталог Java в архиве.');
        await rename(path.join(extracted, roots[0].name), path.join(extracted, 'runtime'));
      }
      await validate(extracted);
      await rm(destination, { recursive: true, force: true });
      await rename(extracted, destination);
      return destination;
    } catch (error) {
      throw new Error(`Не удалось установить ${name}. ${(error as Error).message}`);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}

export async function findServerConfig(directory: string) {
  const platform =
    process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  const base = `config_${platform}`;
  const candidates = process.arch === 'arm64' ? [base + '_arm', base] : [base];
  for (const name of candidates) {
    const candidate = path.join(directory, name);
    if (
      await access(path.join(candidate, 'config.ini')).then(
        () => true,
        () => false,
      )
    )
      return candidate;
  }
  throw new Error('В архиве JDT LS отсутствует конфигурация для этой платформы.');
}
