import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const run = (args) => spawn(process.execPath, args, { stdio: 'inherit' });
const compile = run([require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.electron.json']);
compile.on('exit', (code) => {
  if (code) process.exit(code);
  const vite = run([path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')]);
  let desktop;
  const stop = () => {
    vite.kill();
    desktop?.kill();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const poll = async () => {
    try {
      await fetch('http://127.0.0.1:5173');
    } catch {
      return setTimeout(poll, 200);
    }
    const env = { ...process.env, MR_EDITOR_DEV: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    desktop = spawn(require('electron'), ['.'], { stdio: 'inherit', env });
    desktop.on('exit', () => {
      stop();
      process.exit();
    });
  };
  poll();
});
