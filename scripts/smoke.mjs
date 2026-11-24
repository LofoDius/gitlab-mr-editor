import { _electron as electron } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const env = {
  ...process.env,
  MR_EDITOR_TEST_DATA: await mkdtemp(path.join(os.tmpdir(), 'mr-editor-desktop-')),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.MR_EDITOR_DEV;
const app = await electron.launch({ args: ['.'], env });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: 'Подключиться →' }).waitFor();
  const settings = await page.evaluate(() => window.api.settings());
  if (settings.server !== 'https://gitlab.com' || errors.length)
    throw new Error(JSON.stringify({ settings, errors }));
  const descriptionError = await page.evaluate(async () => {
    try {
      await window.api.openDescription(1, 1, 'team/project');
    } catch (error) {
      return String(error);
    }
  });
  if (!descriptionError?.includes('Сначала подключитесь к GitLab.'))
    throw new Error(`Unexpected openDescription IPC result: ${descriptionError}`);
  console.log('Packaged frontend and sandboxed preload IPC: OK');
} finally {
  await app.close();
}
