import { expect, test } from '@playwright/test';

test('public pages and compact menu fit phone and tablet screens', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      json: { data: path.endsWith('/categories') ? [] : { items: [], nextCursor: null } },
    });
  });

  for (const width of [320, 360, 390, 430, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/', '/login', '/register', '/quen-mat-khau', '/huong-dan']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('main')).toBeVisible();
      if (width === 390 && path === '/') {
        await page.screenshot({ path: 'test-results/mobile-home.png', fullPage: true });
      }
      await expect(async () => {
        const size = await page.evaluate(() => ({
          viewport: innerWidth,
          content: document.documentElement.scrollWidth,
        }));
        expect(size.content, `${path} at ${width}px`).toBeLessThanOrEqual(size.viewport + 1);
      }).toPass();
    }

    if (width <= 760) {
      const dialog = page.getByRole('dialog', { name: 'Menu ShopGo' });
      await expect(async () => {
        await page.getByRole('button', { name: 'Mở menu ShopGo' }).click();
        await expect(dialog).toBeVisible({ timeout: 1000 });
      }).toPass();
      const bounds = await dialog.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
      await expect(dialog).not.toBeVisible();
    }
  }
});
