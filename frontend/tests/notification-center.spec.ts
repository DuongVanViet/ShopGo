import { expect, test } from '@playwright/test';

test('admin publishes an update and news, and a customer reads them from the mobile notification center', async ({
  browser,
  page,
  request,
  baseURL,
}) => {
  test.skip(process.env.E2E_ALLOW_MUTATIONS !== '1', 'Requires disposable local data');
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
  const suffix = crypto.randomUUID();
  const release = 'Cập nhật nhận hàng ' + suffix,
    news = 'Tin ShopGo ' + suffix,
    body = 'Nội dung chi tiết cho khách hàng.';
  await page.goto('/huong-dan');
  await page.getByText('Thử quy trình bằng tài khoản mẫu', { exact: true }).click();
  await page.getByRole('button', { name: 'Chọn tài khoản mẫu' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Admin', exact: true }).click();
  await expect(page).toHaveURL(/\/he-thong$/);
  await page.getByRole('button', { name: 'Thông báo', exact: true }).click();
  for (const [kind, title] of [
    ['release', release],
    ['news', news],
  ]) {
    await page.getByRole('combobox', { name: 'Loại thông báo' }).selectOption(kind);
    await page.getByLabel('Tiêu đề', { exact: true }).fill(title);
    await page.getByLabel('Nội dung', { exact: true }).fill(body);
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/admin/announcements') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Đăng thông báo', exact: true }).click();
    expect((await saved).status()).toBe(201);
  }
  const email = 'notices-' + suffix + '@example.test',
    password = 'ShopGo-notification-test-2026!';
  expect(
    (
      await request.post('/api/v1/auth/register', {
        data: { accountType: 'USER', name: 'Khách nhận tin', email, password },
      })
    ).status(),
  ).toBe(201);
  const ctx = await browser.newContext({
    baseURL,
    viewport: { width: 360, height: 800 },
    colorScheme: 'dark',
  });
  try {
    const customer = await ctx.newPage();
    await customer.goto('/login');
    await customer.getByLabel('Số điện thoại hoặc email', { exact: true }).fill(email);
    await customer.getByLabel('Mật khẩu', { exact: true }).fill(password);
    await customer.getByRole('button', { name: 'Đăng nhập tài khoản' }).click();
    const bell = customer.getByRole('link', { name: 'Thông báo', exact: true });
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(customer.getByRole('link', { name: 'Cập nhật', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(customer.getByRole('button', { name: new RegExp(release) })).toBeVisible();
    await expect(customer.getByRole('button', { name: new RegExp(news) })).toHaveCount(0);
    await customer.getByRole('link', { name: 'Tin tức', exact: true }).click();
    const marked = customer.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/read'),
    );
    await customer.getByRole('button', { name: new RegExp(news) }).click();
    await expect(customer.getByRole('dialog', { name: news })).toContainText(body);
    expect((await marked).status()).toBe(200);
    await customer.keyboard.press('Escape');
    await customer.getByRole('button', { name: 'Chưa đọc', exact: true }).click();
    await expect(customer.getByRole('button', { name: new RegExp(news) })).toHaveCount(0);
    await customer.getByRole('link', { name: 'Theo dõi', exact: true }).click();
    await expect(
      customer.getByRole('heading', { name: 'Chưa có thông báo đơn hàng' }),
    ).toBeVisible();
    for (const width of [320, 390, 768, 1280]) {
      await customer.setViewportSize({ width, height: 800 });
      await expect(bell).toBeVisible();
      expect(
        await customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
    }
    await customer.goBack();
    await expect(customer.getByRole('link', { name: 'Tin tức', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  } finally {
    await ctx.close();
  }
});
