import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const env = { ...process.env, MR_EDITOR_DEV: '1' };
delete env.ELECTRON_RUN_AS_NODE;

const vite = await createServer();
let desktop;
let compile;
let timer;
let rebuildPending = false;
let rebuilding = false;
let stopping = false;

const watchers = ['electron', 'shared'].map((dir) =>
  watch(dir, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => void rebuildDesktop(), 150);
  }),
);

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  watchers.forEach((watcher) => watcher.close());
  compile?.kill();
  desktop?.kill();
  await vite.close();
  process.exitCode = code;
}

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

async function rebuildDesktop() {
  rebuildPending = true;
  if (rebuilding || stopping) return;
  rebuilding = true;
  try {
    while (rebuildPending && !stopping) {
      rebuildPending = false;
      compile = spawn(
        process.execPath,
        [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.electron.json'],
        { stdio: 'inherit' },
      );
      const [code] = await once(compile, 'exit');
      compile = undefined;
      if (code !== 0 || rebuildPending || stopping) continue;

      if (desktop) {
        const previous = desktop;
        desktop = undefined;
        const exited = once(previous, 'exit');
        previous.kill();
        await exited;
      }
      if (rebuildPending || stopping) continue;

      const child = spawn(require('electron'), ['.'], { stdio: 'inherit', env });
      desktop = child;
      child.once('error', (error) => {
        console.error(error);
        void stop(1);
      });
      child.once('exit', (code) => {
        if (desktop === child) {
          desktop = undefined;
          void stop(code ?? 1);
        }
      });
    }
  } catch (error) {
    console.error(error);
    await stop(1);
  } finally {
    rebuilding = false;
  }
}

try {
  await vite.listen();
  vite.printUrls();
  await rebuildDesktop();
} catch (error) {
  console.error(error);
  await stop(1);
}
