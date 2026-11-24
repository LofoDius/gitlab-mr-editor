import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Connection } from '../shared/types.js';
let askpassPath = '';
const networkProcesses = new Set<ChildProcess>();
export function cancelGitFetch() {
  for (const child of networkProcesses) child.kill('SIGTERM');
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stdout: string,
  ) {
    super(message);
  }
}

export async function git(
  args: string[],
  cwd: string,
  connection?: Connection,
  raw = false,
  options?: { indexFile?: string; input?: string },
): Promise<string> {
  let close = () => {};
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  if (options?.indexFile) Object.assign(env, { GIT_INDEX_FILE: options.indexFile });
  // Credentials travel over a short-lived loopback channel, never in process arguments.
  if (connection) {
    const secret = randomBytes(32).toString('hex');
    const server = createServer((req, res) => {
      if (req.headers.authorization !== secret) {
        res.writeHead(403).end();
        return;
      }
      res.end(req.url === '/username' ? 'oauth2' : connection.token);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Credential channel failed');
    Object.assign(env, {
      MR_CREDENTIAL_PORT: String(address.port),
      MR_CREDENTIAL_SECRET: secret,
      // Git executes this path directly, including any spaces.
      GIT_ASKPASS: askpassPath,
      ELECTRON_RUN_AS_NODE: '1',
      MR_NODE: process.execPath,
      MR_ASKPASS_JS: path.join(__dirname, 'askpass.js'),
    });
    if (connection.caFile) Object.assign(env, { GIT_SSL_CAINFO: connection.caFile });
    close = () => server.close();
  }
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'credential.helper=',
          '-c',
          'http.followRedirects=false',
          ...args,
        ],
        { cwd, env, windowsHide: true },
      );
      if (args.includes('fetch')) networkProcesses.add(child);
      child.stdin.on('error', () => {});
      child.stdin.end(options?.input);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (b) => {
        stdout += b;
      });
      child.stderr.on('data', (b) => {
        stderr += b;
      });
      const timer = setTimeout(() => child.kill('SIGTERM'), 5 * 60_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        networkProcesses.delete(child);
        clearTimeout(timer);
        if (code === 0) resolve(raw ? stdout : stdout.trimEnd());
        else
          reject(
            new GitError(
              (stderr || `Git завершился с кодом ${code}`)
                .replaceAll(connection?.token || '\0', '[redacted]')
                .slice(0, 3000),
              code,
              stdout,
            ),
          );
      });
    });
  } finally {
    close();
  }
}
export async function prepareAskpass(directory: string) {
  await mkdir(directory, { recursive: true });
  const shell = path.join(directory, 'askpass.sh');
  await writeFile(shell, '#!/bin/sh\nexec "$MR_NODE" "$MR_ASKPASS_JS" "$@"\n');
  await chmod(shell, 0o700);
  askpassPath = shell;
}
