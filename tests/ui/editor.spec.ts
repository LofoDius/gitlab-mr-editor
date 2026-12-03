import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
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
      approvedBy: [] as number[],
      has_conflicts: false,
      head_pipeline: { status: 'success' },
    };
    const workspace = {
      key: 'a'.repeat(24),
      head: 'abc',
      base: 'base',
      drafts: {} as Record<string, string>,
      conflicts: [],
      trusted: false,
      targetAhead: true,
      files: [
        {
          oldPath: 'src/Account.java',
          path: 'src/Account.java',
          status: 'M',
          binary: false,
          before: 'class Account {\n  int count = 1;\n' + '\n'.repeat(10) + '  int limit = 1;\n}\n',
          after: 'class Account {\n  int count = 2;\n' + '\n'.repeat(10) + '  int limit = 2;\n}\n',
        },
        {
          oldPath: 'src/Next.txt',
          path: 'src/Next.txt',
          status: 'M',
          binary: false,
          before: 'start\nbefore\nend\n',
          after: 'start\nafter\nend\n',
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
      listJdks: async () => [{ home: '/jdk21', version: '21.0.8', major: 21 }],
      chooseJdk: async () => ({ home: '/custom-jdk17', version: '17.0.16', major: 17 }),
      restore: async () => null,
      connect: async () => user,
      disconnect: async () => {},
      saveSettings: async (settings) => record('saveSettings', settings),
      projects: async () => ({
        hasNext: false,
        rows: [
          {
            id: 1,
            name: 'Accounts',
            path_with_namespace: 'team/accounts',
            http_url_to_repo: '',
            starred: true,
          },
        ],
      }),
      openDescription: async (...args) => {
        record('openDescription', ...args);
        return {
          title: 'Update account',
          markdown: '## Changes',
          html: `<h2>Changes</h2>
            <ul class="task-list"><li class="task-list-item"><input type="checkbox" checked> Done</li></ul>
            <table><tr><th>Field</th><td>Account</td></tr></table>
            <p><a href="/team/app/-/issues/42">#42</a>
            <a href="javascript:alert(1)">Unsafe</a><gl-emoji>🎉</gl-emoji></p>`,
          mrUrl: 'https://gitlab.example.test/team/app/-/merge_requests/8',
          projectUrl: 'https://gitlab.example.test/team/app/',
        };
      },
      project: async () => ({
        id: 1,
        name: 'Accounts',
        path_with_namespace: 'team/accounts',
        http_url_to_repo: '',
      }),
      mrs: async (_project, page, state) => {
        record('mrs', page, state);
        if (state === 'closed') return { rows: [], hasNext: false };
        return page === 1
          ? {
              hasNext: true,
              rows: Array.from({ length: 25 }, (_, i) => ({
                ...mr,
                id: i + 2,
                iid: i + 100,
                title: `Earlier MR ${i + 1}`,
              })),
            }
          : { rows: [mr], hasNext: false };
      },
      mr: async () => structuredClone(mr),
      preloadProject: async (id) => {
        record('preloadProject', id);
      },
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
        setTimeout(() => {
          mr.sha = workspace.head;
          mr.detailed_merge_status = 'checking';
        }, 300);
        setTimeout(() => {
          mr.detailed_merge_status = 'conflict';
          mr.has_conflicts = true;
        }, 1300);
        return { workspace: structuredClone(workspace), message: 'Правки отправлены.' };
      },
      mergeTarget: async (key) => {
        record('mergeTarget', key);
        workspace.targetAhead = false;
        return structuredClone(workspace);
      },
      refreshTarget: async () => workspace.targetAhead,
      openConflict: async (...args) => {
        record('openConflict', ...args);
        return null;
      },
      conflictDetails: async () => ({
        sourceBranch: 'agent/account-fix',
        targetBranch: 'main',
        files: [
          {
            path: 'Account.java',
            source: { text: 'ours\n' + '\n'.repeat(8) + 'oursOnly\n' },
            target: { text: 'theirs\n' + '\n'.repeat(8) + 'unchanged\n' },
            baseText: 'base\n' + '\n'.repeat(8) + 'unchanged\n',
            editable: true,
          },
          {
            path: 'deleted.txt',
            source: { text: 'existing\n' },
            target: null,
            baseText: 'before deletion\n',
            editable: true,
          },
        ],
      }),
      submitConflicts: async (...args) => {
        record('submitConflicts', ...args);
      },
      closeConflicts: async () => {},
      discard: async () => structuredClone(workspace),
      discussions: async () => [
        {
          id: 'd1',
          notes: [
            {
              id: 1,
              body: 'Please check the default',
              position: { old_path: 'src/Account.java', old_line: 2 },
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
        mr.approvedBy = args[2] === 'approve' ? [user.id] : [];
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
      documentUri: async (_key, path) => `file:///workspace/${path}`,
      readCode: async () => '',
      onStatus: () => () => {},
      onLsp: () => () => {},
    };
  });
});

test('connect, choose project, edit diff, send one commit and review discussions', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByLabel('Access token').fill('test-token');
  await page.getByRole('button', { name: 'Подключиться →' }).click();
  const projectSearch = page.getByPlaceholder('Поиск проектов…');
  await projectSearch.click();
  await expect(projectSearch).toBeVisible();
  await page.locator('.brand').click();
  await expect(projectSearch).toBeHidden();
  await page.locator('.project-control > button').click();
  await expect(projectSearch).toBeVisible();
  await page.getByRole('button', { name: /★.*team\/accounts/ }).click();
  await expect(page.getByRole('button', { name: 'Настройки' })).toHaveText('⚙');
  await page.getByRole('button', { name: 'Настройки' }).click();
  const jdk = page.getByRole('combobox', { name: 'JDK проекта по умолчанию' });
  await expect(jdk.getByRole('option').last()).toHaveText('Добавить JDK');
  await expect(jdk.getByRole('option', { name: /21.0.8/ })).toHaveCount(1);
  await jdk.selectOption('add');
  await expect(jdk).toHaveValue('/custom-jdk17');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).calls
            .filter((call: { name: string }) => call.name === 'saveSettings')
            .at(-1)?.args[0],
      ),
    )
    .toMatchObject({ projectJdk: '/custom-jdk17', manualJdks: ['/custom-jdk17'] });

  await expect(page.getByRole('button', { name: 'Загрузить ещё' })).toHaveCount(0);
  await expect(page.getByText('Earlier MR 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Handle missing account', { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).calls.some(
        (call: any) => call.name === 'preloadProject' && call.args[0] === 1,
      ),
    ),
  ).toBe(true);
  await page.getByText('Earlier MR 25', { exact: true }).scrollIntoViewIfNeeded();
  await page.locator('.list-page').evaluate((list) => (list.scrollTop = list.scrollHeight));
  await expect(page.getByText('Handle missing account', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).calls
        .filter((call: any) => call.name === 'mrs')
        .map((call: any) => call.args[0]),
    ),
  ).toEqual([1, 2]);
  await expect(page.getByRole('heading', { name: 'team/accounts' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Статус МРов' }).selectOption('closed');
  await expect(page.getByText('МРов нет', { exact: true })).toBeVisible();
  const refreshList = page.getByRole('button', { name: 'Обновить список МРов' });
  await expect(refreshList.locator('svg')).toBeVisible();
  await expect(refreshList).toHaveText('');
  await refreshList.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).calls.filter(
            (call: any) => call.name === 'mrs' && call.args[1] === 'closed',
          ).length,
      ),
    )
    .toBe(2);
  await page.getByRole('combobox', { name: 'Статус МРов' }).selectOption('opened');
  await page.getByText('Earlier MR 25', { exact: true }).scrollIntoViewIfNeeded();
  await page.locator('.list-page').evaluate((list) => (list.scrollTop = list.scrollHeight));
  await page.getByRole('button', { name: /Handle missing account/ }).click();
  await expect(page.locator('.monaco-diff-editor'))
    .toBeVisible()
    .catch((error) => {
      if (errors.length) throw new Error(errors.join('\n'), { cause: error });
      throw error;
    });
  const header = page.locator('.mr-header');
  const back = header.getByRole('button', { name: 'Назад к списку МРов' });
  await expect(back.locator('svg')).toBeVisible();
  await expect(back).toHaveText('');
  const modified = page.locator('.monaco-diff-editor .editor.modified');
  const firstChange = modified.getByText('int count = 2;', { exact: true });
  const secondChange = modified.getByText('int limit = 2;', { exact: true });
  const cursor = modified.locator('.cursors-layer .cursor');
  const cursorDistance = async (line: typeof cursor) => {
    const [cursorBox, lineBox] = await Promise.all([cursor.boundingBox(), line.boundingBox()]);
    return cursorBox && lineBox ? Math.abs(cursorBox.y - lineBox.y) : Infinity;
  };
  await expect(modified.locator(':focus')).toHaveCount(1);
  await expect.poll(() => cursorDistance(firstChange)).toBeLessThan(3);
  await page.keyboard.press('PageDown');
  await expect.poll(() => cursorDistance(secondChange)).toBeLessThan(3);
  await expect(
    header.getByRole('button', { name: 'Обновить', exact: true }).locator('svg'),
  ).toBeVisible();
  await expect(header.locator('button + .mr-title')).toBeVisible();
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toHaveAttribute('aria-pressed', 'false');
  await approve.click();
  await expect(approve).toHaveAttribute('aria-pressed', 'true');
  await approve.click();
  await expect(approve).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Влить main', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Влить main', exact: true })).toHaveCount(0);
  await expect(page.getByText('Было → Стало')).toHaveCount(0);
  await firstChange.click();
  const firstTop = (await cursor.boundingBox())!.y;
  await page.keyboard.press('PageDown');
  await expect
    .poll(async () => (await cursor.boundingBox())?.y ?? -Infinity)
    .toBeGreaterThan(firstTop);
  await page.keyboard.press('PageUp');
  await expect.poll(async () => (await cursor.boundingBox())?.y ?? -Infinity).toBe(firstTop);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  const lastChangeHint = page.getByText('Это последнее изменение в файле');
  await expect(lastChangeHint).toBeVisible();
  await expect(lastChangeHint).toBeHidden({ timeout: 4000 });
  await expect(page.locator('.file-heading')).toHaveText('src/Account.java');
  await page.keyboard.press('PageDown');
  await expect(page.locator('.file-heading')).toHaveText('src/Next.txt');
  await expect(modified.getByText('start', { exact: true })).toBeVisible();
  const nextChange = modified.getByText('after', { exact: true });
  await expect.poll(() => cursorDistance(nextChange)).toBeLessThan(3);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('PageUp');
  await expect(page.locator('.file-heading')).toHaveText('src/Account.java');
  await expect(page.getByText('Это первое изменение в файле')).toHaveCount(0);
  await expect.poll(() => cursorDistance(secondChange)).toBeLessThan(3);
  await page.getByRole('button', { name: /Next.txt/ }).click();
  await expect(page.locator('.monaco-diff-editor .editor.modified').locator(':focus')).toHaveCount(
    1,
  );
  await page.keyboard.press('PageDown');
  await expect.poll(() => cursorDistance(nextChange)).toBeLessThan(3);
  await page.getByRole('button', { name: /Account.java/ }).click();
  await secondChange.hover();
  await page.getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(modified.getByText('int limit = 1;', { exact: true })).toBeVisible();
  await expect(firstChange).toBeVisible();
  await modified.click({ position: { x: 200, y: 45 } });
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('// correction');
  await expect(page.getByRole('button', { name: 'Отправить · 1', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Отправить · 1', exact: true }).click();
  await page.getByRole('button', { name: 'Создать коммит и отправить' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Проверка возможности слияния…' }),
  ).toBeVisible();
  await expect(page.locator('footer')).toContainText('Правки отправлены.');
  await page.getByRole('button', { name: 'Конфликт веток · Разрешить…' }).click();
  expect(
    await page.evaluate(() =>
      (window as any).calls.some((call: any) => call.name === 'openConflict'),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'send').length),
  ).toBe(1);
  await page.getByRole('button', { name: 'Открыть обсуждение', exact: true }).click();
  await expect(page.getByText('Please check the default')).toBeVisible();
  await page.getByPlaceholder('Написать комментарий…').fill('Checked.');
  await page.getByRole('button', { name: 'Отправить комментарий' }).click();
  await page.locator('.discussions').getByRole('button', { name: '×' }).click();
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
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(back).toHaveCount(0);
  await expect(page.getByText('Earlier MR 1', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);

  await page.setViewportSize({ width: 950, height: 580 });
  await page.goto('/?conflicts=1');
  await expect(page.getByRole('heading', { name: 'Разрешение конфликтов' })).toBeVisible();
  const panes = page.locator('.conflict-editors > section');
  await expect(panes).toHaveCount(3);
  const source = panes.nth(0);
  const result = panes.nth(1);
  const target = panes.nth(2);
  await expect(result.getByText('base', { exact: true })).toBeVisible();
  await expect(source.locator('.line-insert').first()).toBeVisible();
  await expect(target.locator('.line-insert').first()).toBeVisible();
  const sourceFirst = source.getByRole('button', {
    name: 'Перенести изменение из ветки MR (блок 1)',
  });
  const sourceSecond = source.getByRole('button', {
    name: 'Перенести изменение из ветки MR (блок 2)',
  });
  const targetFirst = target.getByRole('button', {
    name: 'Перенести изменение из целевой ветки (блок 1)',
  });
  await expect(page.getByRole('button', { name: 'Отмена', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByRole('button', { name: 'Отправить решения' })).toBeInViewport({
    ratio: 1,
  });
  await sourceFirst.focus();
  await page.keyboard.press('PageDown');
  await expect(sourceFirst).toHaveAttribute('aria-current', 'true');
  await expect(targetFirst).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('PageDown');
  await expect(sourceSecond).toHaveAttribute('aria-current', 'true');
  await expect(targetFirst).not.toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('PageUp');
  await expect(targetFirst).toHaveAttribute('aria-current', 'true');
  await source.getByRole('button', { name: 'Перенести изменение из ветки MR (блок 1)' }).click();
  await expect(result.getByText('ours', { exact: true })).toBeVisible();
  await expect(result.locator('.conflict-applied-line')).toHaveCount(1);
  const revertSourceFirst = source.getByRole('button', {
    name: 'Отменить изменение из ветки MR (блок 1)',
  });
  await expect(revertSourceFirst).toHaveText('×');
  await source.getByRole('button', { name: 'Перенести изменение из ветки MR (блок 2)' }).click();
  await page.getByRole('button', { name: /deleted.txt/ }).click();
  await page.getByRole('button', { name: /Account.java/ }).click();
  await revertSourceFirst.click();
  await expect(result.getByText('base', { exact: true })).toBeVisible();
  await expect(result.getByText('oursOnly', { exact: true })).toBeVisible();
  await expect(result.locator('.conflict-applied-line')).toHaveCount(1);
  await expect(sourceFirst).toBeVisible();
  await target
    .getByRole('button', { name: 'Перенести изменение из целевой ветки (блок 1)' })
    .click();
  await expect(result.getByText('theirs', { exact: true })).toBeVisible();
  await expect(result.getByText('oursOnly', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Подтвердить результат' }).click();
  const sendResolutions = page.getByRole('button', { name: 'Отправить решения' });
  await expect(sendResolutions).toBeDisabled();
  await page.getByRole('button', { name: /deleted.txt/ }).click();
  await expect(target.locator('.line-delete.view-lines')).toBeVisible();
  await target.getByRole('button', { name: '← Удалить как в target' }).click();
  await expect(result.getByText('before deletion', { exact: true })).toHaveCount(0);
  await source.getByRole('button', { name: 'Взять весь файл из MR →' }).click();
  await expect(result.getByText('existing', { exact: true })).toBeVisible();
  await target
    .getByRole('button', { name: 'Перенести изменение из целевой ветки (блок 1)' })
    .click();
  await expect(result.getByText('existing', { exact: true })).toHaveCount(0);
  await expect(result.locator('.conflict-applied-deletion')).toBeVisible();
  await target
    .getByRole('button', { name: 'Отменить изменение из целевой ветки (блок 1)' })
    .click();
  await expect(result.getByText('existing', { exact: true })).toBeVisible();
  await targetFirst.click();
  await sendResolutions.click();
  expect(
    await page.evaluate(
      () => (window as any).calls.find((call: any) => call.name === 'submitConflicts')?.args[0],
    ),
  ).toEqual([
    { path: 'Account.java', choice: 'edit', text: 'theirs\n' + '\n'.repeat(8) + 'oursOnly\n' },
    { path: 'deleted.txt', choice: 'target' },
  ]);
  expect(errors).toEqual([]);
});

test('MR description renders GitLab content and closes without leaving the editor', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Access token').fill('test-token');
  await page.getByRole('button', { name: 'Подключиться →' }).click();
  await page.getByRole('button', { name: /★.*team\/accounts/ }).click();
  await page.getByText('Earlier MR 25', { exact: true }).scrollIntoViewIfNeeded();
  await page.locator('.list-page').evaluate((list) => (list.scrollTop = list.scrollHeight));
  await page.getByRole('button', { name: /Handle missing account/ }).click();
  await page.getByRole('button', { name: 'Описание', exact: true }).click();
  expect(
    await page.evaluate(() =>
      (window as any).calls.find((call: any) => call.name === 'openDescription'),
    ),
  ).toEqual({ name: 'openDescription', args: [1, 42, 'team/accounts'] });
  await expect(page.getByRole('heading', { name: 'Update account' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Changes' })).toBeVisible();
  await expect(page.getByRole('checkbox')).toBeChecked();
  await expect(page.getByRole('checkbox')).toBeDisabled();
  await expect(page.getByRole('cell', { name: 'Account' })).toBeVisible();
  await expect(page.getByRole('link', { name: '#42' })).toHaveAttribute(
    'href',
    'https://gitlab.example.test/team/app/-/issues/42',
  );
  await expect(page.getByRole('link', { name: 'Unsafe' })).toHaveCount(0);
  await expect(page.getByText('🎉')).toBeVisible();
  const description = page.getByRole('dialog', { name: 'Описание MR' });
  await description.getByRole('heading', { name: 'Changes' }).click();
  await expect(description).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(description).toBeHidden();
  const openDescription = page.getByRole('button', { name: 'Описание', exact: true });
  await expect(openDescription).toBeFocused();
  await openDescription.click();
  await expect(description).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(description).toBeHidden();
});

test('diff discussion buttons reveal the corresponding threads', async ({ page }) => {
  await page.goto('/');
  const path = 'src/Account.java';
  const hash = createHash('sha1').update(path).digest('hex');
  await page.evaluate(
    ({ path, hash }) => {
      const note = {
        author: { id: 1, name: 'Alice', username: 'alice' },
        resolvable: true,
        resolved: false,
        system: false,
      };
      window.api.discussions = async () => [
        {
          id: 'inline',
          notes: [
            {
              ...note,
              id: 1,
              body: 'Old line\n\n<!-- ai-self-healing:marker -->',
              position: { old_path: path, old_line: 2 },
            },
          ],
        },
        { id: 'linked', notes: [{ ...note, id: 2, body: `[Check this](#${hash}_0_13)` }] },
        { id: 'general', notes: [{ ...note, id: 3, body: 'General comment' }] },
        {
          id: 'empty',
          notes: [
            { ...note, id: 4, body: '<!-- hidden -->', position: { new_path: path, new_line: 2 } },
          ],
        },
        {
          id: 'system',
          notes: [
            {
              ...note,
              id: 5,
              body: 'System note',
              system: true,
              position: { new_path: path, new_line: 2 },
            },
          ],
        },
        {
          id: 'second-inline',
          notes: [
            {
              ...note,
              id: 6,
              body: 'Also on the first block',
              position: { new_path: path, new_line: 2 },
            },
          ],
        },
      ];
    },
    { path, hash },
  );
  await page.getByLabel('Access token').fill('test-token');
  await page.getByRole('button', { name: 'Подключиться →' }).click();
  await page.getByRole('button', { name: /★.*team\/accounts/ }).click();
  await page.getByText('Earlier MR 25', { exact: true }).scrollIntoViewIfNeeded();
  await page.locator('.list-page').evaluate((list) => (list.scrollTop = list.scrollHeight));
  await page.getByRole('button', { name: /Handle missing account/ }).click();
  await expect(page.getByRole('button', { name: 'Обсуждения', exact: true })).toHaveCount(0);
  const panel = page.locator('.discussions');
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Открыть обсуждения (2)', exact: true }).click();
  await expect(panel.locator('.thread')).toHaveCount(2);
  await expect(panel.getByText('Old line', { exact: true })).toBeVisible();
  await expect(panel.getByText('Also on the first block')).toBeVisible();
  await expect(
    panel.getByText(/ai-self-healing|General comment|Check this|System note/),
  ).toHaveCount(0);
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Открыть обсуждение', exact: true }).click();
  await expect(panel.locator('.thread')).toHaveCount(1);
  await expect(panel.getByText('Check this')).toBeVisible();
  await expect(panel.getByText(/Old line|General comment/)).toHaveCount(0);
});
