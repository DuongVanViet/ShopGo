import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const pwd = 'Tab-session-password-2026!';
async function signIn(page: Page, email: string, password = pwd) {
  await page.goto('/login');
  await page.getByLabel('Số điện thoại hoặc email', { exact: true }).fill(email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập tài khoản' }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_ALLOW_MUTATIONS !== '1', 'Uses disposable local accounts.');
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
});

test('tabs keep independent accounts on reload, transient errors and logout, including a copied opener', async ({
  page,
  context,
  request,
}) => {
  const profiles = ['Khách An', 'Khách Bình'].map((name) => ({
    name,
    email: `tabs-${crypto.randomUUID()}@example.test`,
  }));
  for (const p of profiles)
    expect(
      (
        await request.post('/api/v1/auth/register', {
          data: { accountType: 'USER', ...p, password: pwd },
        })
      ).status(),
    ).toBe(201);
  await signIn(page, profiles[0].email);
  await page.goto('/tai-khoan');
  const byName = (p: Page, name: string) => p.getByRole('link', { name: `Hồ sơ của ${name}` });
  await expect(byName(page, profiles[0].name)).toBeVisible();
  const opened = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open('/tai-khoan', '_blank');
  });
  const second = await opened;
  await expect(second.getByRole('link', { name: 'Đăng nhập', exact: true })).toBeVisible();
  await signIn(second, profiles[1].email);
  await second.goto('/tai-khoan');
  await Promise.all([page.reload(), second.reload()]);
  await expect(byName(page, profiles[0].name)).toBeVisible();
  await expect(byName(second, profiles[1].name)).toBeVisible();
  await page.route(
    '**/api/v1/me',
    (route) => route.fulfill({ status: 503, json: { error: { message: 'Tạm mất kết nối' } } }),
    { times: 1 },
  );
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Chưa thể khôi phục phiên đăng nhập' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(byName(page, profiles[0].name)).toBeVisible();
  await second.getByRole('button', { name: 'Đăng xuất', exact: true }).first().click();
  await second.reload();
  await expect(second.getByRole('link', { name: 'Đăng nhập', exact: true })).toBeVisible();
  await page.reload();
  await expect(byName(page, profiles[0].name)).toBeVisible();
});

test('customer recovers password using private local delivery and signs back in', async ({
  page,
  request,
}) => {
  const mailbox = process.env.E2E_RESET_MAILBOX;
  test.skip(!mailbox, 'Requires local worker mailbox directory.');
  const email = `recovery-${crypto.randomUUID()}@example.test`,
    nextPassword = 'New-tab-password-2026!';
  expect(
    (
      await request.post('/api/v1/auth/register', {
        data: { accountType: 'USER', name: 'Khách khôi phục', email, password: pwd },
      })
    ).status(),
  ).toBe(201);
  await page.goto('/login');
  await page.getByRole('link', { name: 'Quên mật khẩu?' }).click();
  await page.getByLabel('Số điện thoại hoặc email', { exact: true }).fill(email);
  const response = page.waitForResponse((r) => r.url().endsWith('/auth/password-reset/request'));
  await page.getByRole('button', { name: 'Gửi mã qua email' }).click();
  const id = (await (await response).json()).data.challengeId;
  let code = '';
  await expect
    .poll(async () => {
      code = (await readFile(join(mailbox!, id + '.txt'), 'utf8').catch(() => '')).trim();
      return code;
    })
    .toMatch(/^\d{6}$/);
  await page.getByLabel('Mã xác minh').fill(code);
  await page.getByLabel('Mật khẩu mới', { exact: true }).fill(nextPassword);
  await page.getByLabel('Nhập lại mật khẩu mới').fill(nextPassword);
  await page.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
  await page.getByRole('link', { name: 'Đăng nhập với mật khẩu mới' }).click();
  await signIn(page, email, nextPassword);
  await expect(page.getByRole('link', { name: 'Hồ sơ của Khách khôi phục' })).toBeVisible();
});
