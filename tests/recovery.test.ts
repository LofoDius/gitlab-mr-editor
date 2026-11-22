import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../electron/store';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

test('settings are persisted atomically and readable by a fresh process instance', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mr-settings-'));
  const filename = path.join(dir, 'settings.json');
  const original = new Store(filename, {
    secret: '',
    settings: { server: 'https://example.test' },
  });
  original.set('secret', 'encrypted-value');
  const restored = new Store(filename, { secret: '', settings: { server: '' } });
  assert.equal(restored.get('secret'), 'encrypted-value');
  assert.equal(restored.get('settings').server, 'https://example.test');
  await writeFile(filename, '{broken');
  assert.throws(() => new Store(filename, { secret: '' }));
  assert.equal(await readFile(filename, 'utf8'), '{broken');
});
