import { expect, test } from '@playwright/test';

test('description window displays formatted GitLab content with read-only tasks and safe links', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'api', {
      value: {
        descriptionDetails: async () => ({
          title: 'Update account',
          markdown: '## Changes',
          html: `<h2>Changes</h2>
            <ul class="task-list"><li class="task-list-item"><input type="checkbox" checked> Done</li></ul>
            <table><tr><th>Field</th><td>Account</td></tr></table>
            <p><a href="/team/app/-/issues/42">#42</a>
            <a href="javascript:alert(1)">Unsafe</a><gl-emoji>🎉</gl-emoji></p>`,
          mrUrl: 'https://gitlab.example.test/team/app/-/merge_requests/8',
          projectUrl: 'https://gitlab.example.test/team/app/',
        }),
      },
    });
  });

  await page.goto('/?description=1');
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
});
