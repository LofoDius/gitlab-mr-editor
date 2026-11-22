import { test, expect } from '@playwright/test';

test('connect, choose project, edit diff, send one commit and review discussions', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const settings = {
      server: 'https://gitlab.example.test',
      caFile: '',
      authorName: 'Alice',
      authorEmail: 'alice@example.test',
      javaHome: '',
      jdtlsHome: '',
      projectJdks: '',
    };
    const user = { id: 1, name: 'Alice', username: 'alice' };
    const mr = {
      id: 1,
      iid: 42,
      title: 'Handle missing account',
      description: '',
      state: 'opened',
      draft: false,
      author: user,
      source_branch: 'agent/account-fix',
      target_branch: 'main',
      source_project_id: 1,
      target_project_id: 1,
      sha: 'abc',
      web_url: '',
      updated_at: '',
      detailed_merge_status: 'mergeable',
      head_pipeline: { status: 'success' },
    };
    const workspace = {
      key: 'a'.repeat(24),
      head: 'abc',
      base: 'base',
      drafts: {} as Record<string, string>,
      conflicts: [],
      trusted: false,
      files: [
        {
          oldPath: 'src/Account.java',
          path: 'src/Account.java',
          status: 'M',
          binary: false,
          before: 'class Account {\n  int count = 1;\n}\n',
          after: 'class Account {\n  int count = 2;\n}\n',
        },
      ],
    };
    (window as any).calls = [];
    const record = (name: string, ...args: unknown[]) => (window as any).calls.push({ name, args });
    window.api = {
      cancelOperation: async () => {},
      closeReady: async () => {},
      onBeforeClose: () => () => {},
      settings: async () => settings,
      restore: async () => null,
      connect: async () => user,
      disconnect: async () => {},
      saveSettings: async () => {},
      projects: async () => [
        {
          id: 1,
          name: 'Accounts',
          path_with_namespace: 'team/accounts',
          http_url_to_repo: '',
          starred: true,
        },
      ],
      project: async () => ({
        id: 1,
        name: 'Accounts',
        path_with_namespace: 'team/accounts',
        http_url_to_repo: '',
      }),
      mrs: async () => [mr],
      mr: async () => mr,
      open: async () => structuredClone(workspace),
      snapshot: async () => structuredClone(workspace),
      draft: async (key, path, content) => {
        workspace.drafts[path] = content;
        record('draft', key, path, content);
      },
      send: async (key, message) => {
        record('send', key, message);
        workspace.files[0].after = workspace.drafts['src/Account.java'];
        workspace.drafts = {};
        workspace.head = 'new';
        return { workspace: structuredClone(workspace), message: 'Правки отправлены.' };
      },
      discard: async () => structuredClone(workspace),
      discussions: async () => [
        {
          id: 'd1',
          notes: [
            {
              id: 1,
              body: 'Please check the default',
              author: user,
              resolvable: true,
              resolved: false,
              system: false,
            },
          ],
        },
      ],
      comment: async (...args) => {
        record('comment', ...args);
      },
      resolve: async () => {},
      action: async (...args) => {
        record('action', ...args);
      },
      javaStart: async () => ({ running: true, message: 'ready' }),
      javaStop: async () => {},
      lsp: async (method, params) =>
        method === 'textDocument/completion'
          ? [{ label: 'getCount', kind: 2, insertText: 'getCount()', detail: 'int getCount()' }]
          : method === 'completionItem/resolve'
            ? params
            : null,
      lspNotify: async () => {},
      documentUri: async () => 'file:///workspace/src/Account.java',
      readCode: async () => '',
      onStatus: () => () => {},
      onLsp: () => () => {},
    };
  });
  await page.goto('/');
  await page.getByLabel('Access token').fill('test-token');
  await page.getByRole('button', { name: 'Подключиться →' }).click();
  await page.getByRole('button', { name: /★.*team\/accounts/ }).click();
  await page.getByRole('button', { name: /Handle missing account/ }).click();
  await expect(page.locator('.monaco-diff-editor')).toBeVisible();
  const modified = page.locator('.monaco-diff-editor .editor.modified');
  await modified.click({ position: { x: 200, y: 45 } });
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('// correction');
  await expect(page.getByRole('button', { name: 'Отправить · 1', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Отправить · 1', exact: true }).click();
  await page.getByRole('button', { name: 'Создать коммит и отправить' }).click();
  await expect(page.locator('footer')).toContainText('Правки отправлены.');
  expect(
    await page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'send').length),
  ).toBe(1);
  await page.getByRole('button', { name: 'Обсуждения', exact: true }).click();
  await expect(page.getByText('Please check the default')).toBeVisible();
  await page.getByPlaceholder('Написать комментарий…').fill('Checked.');
  await page.getByRole('button', { name: 'Отправить комментарий' }).click();
  await page.getByRole('button', { name: 'Подключить Java', exact: true }).click();
  await page.getByRole('button', { name: 'Доверять и подключить' }).click();
  await expect(page.getByRole('button', { name: '● Java подключена' })).toBeVisible();
  await page.locator('.monaco-diff-editor .editor.modified').click({ position: { x: 200, y: 45 } });
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('account.');
  await expect(page.locator('.suggest-widget.visible')).toContainText('getCount');
  await page.keyboard.press('Enter');
  await page.screenshot({ path: 'test-results/editor.png', fullPage: true });
  expect(errors).toEqual([]);
});
