import { test, expect, type Browser, type Page } from '@playwright/test';
import { choosePickupStore, pickupStoreButton } from './store-picker';

async function openDemoSignIn(page: Page) {
  await page.goto('/huong-dan');
  await page.getByText('Thử quy trình bằng tài khoản mẫu', { exact: true }).click();
  await page.getByRole('button', { name: 'Chọn tài khoản mẫu', exact: true }).click();
}

async function login(page: Page, role: string) {
  await openDemoSignIn(page);
  await page.getByRole('dialog').getByRole('button', { name: role, exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const landing =
    role === 'Admin'
      ? '/he-thong'
      : role === 'Quản lý'
        ? '/quan-ly'
        : role === 'Soạn hàng'
          ? '/soan-hang'
          : role === 'Quầy nhận'
            ? '/nhan-hang'
            : '/';
  await expect(page).toHaveURL(new RegExp(`${landing.replace('/', '\\/')}$`));
}
test('customer sees the exact store address, in-app pin and Google Maps directions', async ({
  page,
}) => {
  const stores = [
    {
      id: '00000000-0000-4000-a000-000000000001',
      code: 'Q1',
      name: 'Chợ Xanh Quận 1',
      address: '25 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP.HCM',
      latitude: 10.7769,
      longitude: 106.7009,
    },
    {
      id: '00000000-0000-4000-a000-000000000002',
      code: 'NO-PIN',
      name: 'Cửa hàng chưa ghim',
      address: '12 Lê Lợi, Phường Bến Thành, Quận 1, TP.HCM',
      latitude: null,
      longitude: null,
    },
  ];
  await page.route(/\/api\/v1\/stores\?/, (route) =>
    route.fulfill({ json: { data: { items: stores, nextCursor: null } } }),
  );
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({ json: { data: { accessToken: 'customer-location-token' } } }),
  );
  await page.route('**/api/v1/me/favorites', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({
      json: {
        data: {
          id: '00000000-0000-4000-a000-000000000099',
          displayName: 'Khách hàng vị trí',
          phoneNormalized: '+84909999999',
          emailNormalized: 'customer.location@example.test',
          accountType: 'USER',
          isAdmin: false,
          canRefund: false,
          memberships: [],
          ownedStores: [],
        },
      },
    }),
  );
  await page.route(/\/api\/v1\/stores\/[^/]+\/categories/, (route) =>
    route.fulfill({ json: { data: [] } }),
  );
  await page.route(/\/api\/v1\/stores\/[^/]+\/products\?/, (route) =>
    route.fulfill({ json: { data: { items: [], nextCursor: null } } }),
  );
  await page.route(/\/api\/v1\/products\?/, (route) =>
    route.fulfill({ json: { data: { items: [], nextCursor: null } } }),
  );
  await page.route('**/api/v1/categories', (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/v1\/cart\?/, (route) =>
    route.fulfill({
      json: {
        data: {
          id: '00000000-0000-4000-a000-000000000098',
          storeId: stores[0].id,
          version: 1,
          items: [],
        },
      },
    }),
  );
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.store-select')).toHaveCount(0);
  await page.getByRole('link', { name: 'Đăng nhập', exact: true }).click();
  await page
    .getByLabel('Số điện thoại hoặc email', { exact: true })
    .fill('customer.location@example.test');
  await page.getByLabel('Mật khẩu', { exact: true }).fill('Customer-location-passphrase!');
  await page.getByRole('button', { name: 'Đăng nhập tài khoản', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.store-select')).toBeVisible();
  await expect(pickupStoreButton(page)).toHaveAccessibleName('Chọn cửa hàng');
  await choosePickupStore(page, stores[0].name);
  await expect(pickupStoreButton(page).locator('small')).toHaveText(stores[0].address);
  await page.getByRole('button', { name: `Xem vị trí ${stores[0].name}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(stores[0].address, { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole('region', { name: `Bản đồ vị trí ${stores[0].name}` }),
  ).toBeVisible();
  await expect(dialog.locator('.shop-map-pin')).toBeVisible();
  const pinLink = dialog.getByRole('link', { name: 'Xem ghim Google Maps' });
  await expect(pinLink).toHaveAttribute(
    'href',
    /maps\/search\/\?api=1&query=10\.776900%2C106\.700900/,
  );
  await expect(pinLink).toHaveAttribute('target', '_blank');
  await expect(dialog.getByRole('link', { name: 'Chỉ đường đến cửa hàng' })).toHaveAttribute(
    'href',
    /maps\/dir\/\?api=1&destination=10\.776900%2C106\.700900&travelmode=driving/,
  );
  await dialog.getByRole('button', { name: 'Đóng' }).click();

  await choosePickupStore(page, stores[1].name);
  await expect(pickupStoreButton(page).locator('small')).toHaveText(stores[1].address);
  await page.getByRole('button', { name: `Xem vị trí ${stores[1].name}` }).click();
  await expect(dialog.getByText('Cửa hàng chưa ghim tọa độ.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('region')).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: /Google Maps|Chỉ đường/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
});
test('catalog uses live products and remains usable on mobile', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const storesResponse = await page.request.get('/api/v1/stores?limit=100');
  const stores = storesResponse.ok() ? await storesResponse.json() : null;
  test.skip(
    !stores?.data?.items?.some((store: { name?: string }) => store.name === 'ShopGo Demo 2'),
    'Cơ sở dữ liệu local không có dữ liệu demo.',
  );
  await page.goto('/');
  await login(page, 'Khách hàng');
  await choosePickupStore(page, 'ShopGo Demo 2');
  await expect(page.getByRole('heading', { name: 'Hôm nay, bạn cần gì?' })).toBeVisible();
  await expect(page.locator('.product-card').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/storefront-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pickupStoreButton(page)).toBeVisible();
  const filterToggle = page.getByRole('button', { name: 'Bộ lọc sản phẩm' });
  await expect(filterToggle).toHaveAttribute('aria-expanded', 'false');
  await filterToggle.click();
  await page.getByLabel('Chỉ hiển thị còn hàng').check();
  await filterToggle.click();
  await expect(filterToggle).toContainText('1');
  await filterToggle.click();
  await page.getByRole('button', { name: 'Xóa tất cả bộ lọc' }).click();
  await expect(page.getByLabel('Chỉ hiển thị còn hàng')).not.toBeChecked();
  await filterToggle.click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.getByLabel('Tìm sản phẩm').fill('khong-co-san-pham-nay-987654');
  await expect(page.getByText('Chưa tìm thấy món bạn cần', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xem tất cả sản phẩm', exact: true }).click();
  await expect(page.locator('.product-card').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/storefront-mobile.png', fullPage: true });
  expect(errors).toEqual([]);
});
test('unavailable backend is explicit and does not fabricate products', async ({ page }) => {
  await page.route('**/api/v1/stores?*', (route) => route.abort());
  await page.route('**/api/v1/products?*', (route) => route.abort());
  await page.route('**/api/v1/categories', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('.error-box[role="alert"]').first()).toBeVisible();
  await expect(page.locator('.product-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Thử lại', exact: true }).first()).toBeVisible();
});
test('checkout, employee chat, QR chat deletion, verified review and inventory', async ({
  browser,
}) => {
  test.setTimeout(150000);
  test.skip(
    process.env.E2E_ALLOW_MUTATIONS !== '1',
    'Requires explicit E2E_ALLOW_MUTATIONS=1 and a local test database.',
  );
  const base = process.env.E2E_BASE_URL || 'http://localhost:3000';
  expect(['localhost', '127.0.0.1']).toContain(new URL(base).hostname);
  const contexts: Awaited<ReturnType<Browser['newContext']>>[] = [];
  async function account(role: string) {
    const context = await browser.newContext({ baseURL: base });
    contexts.push(context);
    const page = await context.newPage();
    await page.goto('/');
    if (role === 'Khách hàng') {
      await openDemoSignIn(page);
      await page
        .getByLabel('Số điện thoại', { exact: true })
        .fill(`+849${String(Date.now()).slice(-8)}`);
      await page.getByRole('button', { name: 'Nhận mã xác thực', exact: true }).click();
      const code = await page.getByRole('dialog').locator('.info-note strong').textContent();
      await page.getByLabel('Mã xác thực', { exact: true }).fill(code!);
      await page.getByRole('button', { name: 'Xác nhận đăng nhập', exact: true }).click();
      await expect(page.getByRole('dialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/$/);
      await choosePickupStore(page, 'ShopGo Demo 2');
      await expect(page.locator('.product-card').first()).toBeVisible();
    } else {
      await login(page, role);
      if (role !== 'Admin') {
        await page.getByLabel('Cửa hàng làm việc').selectOption({ label: 'ShopGo Demo 2' });
      }
    }
    return page;
  }
  const stamp = Date.now(),
    name = `Táo thử nghiệm ${stamp}`,
    barcode = `E2E-${stamp}`;
  try {
    const admin = await account('Admin');
    const adminStoreSelect = admin.getByLabel('Chọn cửa hàng quản trị', { exact: true });
    await adminStoreSelect.selectOption({ label: 'ShopGo Demo 2' });
    await admin.getByLabel('Tên sản phẩm', { exact: true }).fill(name);
    await admin.getByLabel('Mã SKU', { exact: true }).fill(`E2E-${stamp}`);
    await admin.getByLabel('Mã vạch', { exact: true }).fill(barcode);
    await admin.getByLabel('Giá bán (VND)', { exact: true }).fill('25000');
    await admin.getByLabel('Tồn ban đầu', { exact: true }).fill('5');
    await admin.getByRole('button', { name: 'Tạo dữ liệu', exact: true }).click();
    await expect(admin.getByText('Đã lưu dữ liệu thành công.', { exact: false })).toBeVisible();
    const customer = await account('Khách hàng');
    await customer.getByLabel('Tìm sản phẩm').fill(name);
    await expect(customer.getByRole('button', { name: `Thêm ${name}`, exact: true })).toBeVisible();
    await customer.getByRole('button', { name: `Thêm ${name}`, exact: true }).click();
    await expect(customer.getByTestId('cart-count')).toHaveText('1');
    await customer.getByRole('link', { name: /Giỏ hàng/ }).click();
    await customer.getByRole('link', { name: 'Tiếp tục đặt hàng', exact: true }).click();
    await customer.locator('input[name="slot"]').first().check();
    await customer.getByRole('button', { name: 'Xem tổng thanh toán', exact: true }).click();
    await customer.getByRole('button', { name: /Đặt đơn & tiếp tục thanh toán cọc/ }).click();
    await expect(customer).toHaveURL(/\/don-hang\/[a-f0-9-]+$/);
    const orderId = new URL(customer.url()).pathname.split('/').pop()!;
    await customer.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
    await customer.getByRole('button', { name: 'Thanh toán mô phỏng', exact: true }).click();
    await expect(customer.locator('.badge').first()).toContainText('Đã xác nhận');
    const manager = await account('Quản lý');
    await manager.getByRole('button', { name: 'Tồn kho', exact: true }).click();
    await manager.getByLabel('Tìm tồn kho').fill(name);
    await manager
      .getByRole('row')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Vị trí kệ và lô' })
      .click();
    const shelf = manager.getByRole('dialog', { name: 'Vị trí kệ và lô hàng' });
    await shelf.getByLabel('Khu vực').fill('Khu trái cây');
    await shelf.getByLabel('Dãy', { exact: true }).fill('Dãy B');
    await shelf.getByLabel('Kệ hoặc ô').fill('Kệ 3');
    await shelf.getByRole('button', { name: 'Lưu vị trí kệ' }).click();
    await expect(manager.getByText('Đã cập nhật kho.', { exact: true })).toBeVisible();
    await shelf.getByRole('button', { name: 'Đóng' }).click();
    const picker = await account('Soạn hàng');
    await picker
      .locator('.ops-card')
      .filter({ hasText: orderId.slice(0, 8).toUpperCase() })
      .getByRole('button', { name: 'Nhận soạn đơn này', exact: true })
      .click();
    await expect(picker.getByText('Khu trái cây → Dãy B → Kệ 3')).toBeVisible();
    await picker.getByRole('button', { name: 'Báo chênh lệch', exact: true }).click();
    await picker.getByLabel('Số lượng còn tốt thực đếm tại cửa hàng').fill('4');
    await picker.getByLabel('Ghi chú kiểm đếm').fill('Kiểm đếm lại táo trên kệ');
    const jpeg = await picker.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await picker.getByLabel('Ảnh hiện trường').setInputFiles({
      name: 'kiem-dem.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(jpeg, 'base64'),
    });
    await picker.getByRole('button', { name: 'Gửi quản lý' }).click();
    await expect(picker.getByText('Đã gửi số đếm cho quản lý duyệt.')).toBeVisible();
    await manager.getByRole('button', { name: 'Báo chênh lệch', exact: true }).click();
    await manager
      .locator('article')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Xem ảnh hiện trường' })
      .click();
    await expect(manager.getByRole('img', { name: 'Ảnh kiểm đếm tại cửa hàng' })).toBeVisible();
    await manager
      .locator('article')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Duyệt điều chỉnh tồn' })
      .click();
    await expect(manager.getByText('Đã xử lý báo cáo.')).toBeVisible();
    await picker.getByLabel(`Mã hàng ${name}`, { exact: true }).fill(barcode);
    await picker.getByRole('button', { name: 'Xác nhận món', exact: true }).click();
    await expect(
      picker.getByRole('button', { name: 'Đã kiểm tra, sẵn sàng nhận', exact: true }),
    ).toBeEnabled();
    await picker.getByLabel('Vị trí chờ nhận', { exact: true }).fill('A3');
    await picker.getByRole('button', { name: 'Thêm nhóm túi' }).click();
    await picker.getByLabel('Vị trí chờ nhận', { exact: true }).last().fill('Tủ M2');
    await picker.getByRole('button', { name: 'Đã kiểm tra, sẵn sàng nhận', exact: true }).click();
    await expect(
      picker.locator('.info-note').filter({ hasText: 'Đơn đã sẵn sàng.' }),
    ).toBeVisible();
    await customer.bringToFront();
    await expect(
      customer.getByRole('heading', { name: 'Mã nhận túi của bạn', exact: true }),
    ).toBeVisible();
    const token = await customer.getByTestId('pickup-token').textContent();
    await customer.getByRole('button', { name: 'Tôi đã đến' }).click();
    await expect(customer.getByText(/Quầy đã nhận thông báo bạn đến/)).toBeVisible();
    expect(token?.length).toBeGreaterThan(32);
    await expect(
      customer.getByRole('heading', { name: 'Đánh giá cửa hàng', exact: true }),
    ).toHaveCount(0);
    await customer.setViewportSize({ width: 390, height: 844 });
    const chatQuestion = `Tôi có thể đến lấy đơn ${stamp} chưa?`;
    const chatReply = 'Đơn đã sẵn sàng, mời bạn đến nhận.';
    await customer.getByRole('link', { name: 'Chat với cửa hàng', exact: true }).click();
    const chat = customer.getByRole('region', { name: 'Tin nhắn trong cuộc trò chuyện' });
    await expect(chat.getByRole('link', { name: /^Đơn SG-/ })).toHaveAttribute(
      'href',
      `/don-hang/${orderId}`,
    );
    await chat.getByRole('textbox', { name: 'Nội dung tin nhắn' }).fill(chatQuestion);
    await chat.getByRole('button', { name: 'Gửi', exact: true }).click();
    await expect(chat.getByText(chatQuestion, { exact: true })).toBeVisible();
    await picker.getByRole('link', { name: 'Tin nhắn', exact: true }).click();
    const pickerInbox = picker.getByRole('region', { name: 'Cuộc trò chuyện', exact: true });
    const conversation = pickerInbox.getByRole('button', {
      name: new RegExp(chatQuestion.slice(0, -1)),
    });
    await expect(conversation.getByText('Mới', { exact: true })).toBeVisible();
    await conversation.click();
    const staffChat = picker.getByRole('region', { name: 'Tin nhắn trong cuộc trò chuyện' });
    await expect(staffChat.getByText(chatQuestion, { exact: true })).toBeVisible();
    await staffChat.getByRole('textbox', { name: 'Nội dung tin nhắn' }).fill(chatReply);
    await staffChat.getByRole('button', { name: 'Gửi', exact: true }).click();
    await expect(staffChat.getByText(chatReply, { exact: true })).toBeVisible();
    await customer.bringToFront();
    await expect(chat.getByText(chatReply, { exact: true })).toBeVisible();
    await customer.screenshot({ path: 'test-results/order-chat-mobile.png' });

    const counter = await account('Quầy nhận');
    const arrivals = counter
      .locator('section')
      .filter({ has: counter.getByRole('heading', { name: 'Khách đang chờ' }) })
      .last();
    const waitingOrder = arrivals.getByText(new RegExp(orderId.slice(0, 8), 'i'));
    await expect(waitingOrder).toBeVisible();
    await expect(arrivals.getByText('1 túi lạnh · Tủ M2')).toBeVisible();
    await counter.getByLabel('Mã nhận hàng', { exact: true }).fill(token!);
    await counter.getByRole('button', { name: 'Kiểm tra đơn hàng', exact: true }).click();
    await expect(
      counter.getByRole('button', { name: 'Xác nhận bàn giao hàng', exact: true }),
    ).toBeDisabled();
    await counter.getByRole('button', { name: /Xác nhận đã thu 21\.250/ }).click();
    await counter.getByRole('button', { name: 'Xác nhận bàn giao hàng', exact: true }).click();
    await expect(
      counter.getByRole('heading', { name: 'Đã bàn giao thành công!', exact: true }),
    ).toBeVisible();
    await expect(waitingOrder).toHaveCount(0);
    await counter.getByRole('button', { name: 'Bàn giao ca', exact: true }).click();
    await counter.getByLabel('Lưu ý cho ca sau').fill('Đã đối chiếu tiền quầy');
    await counter.getByRole('button', { name: 'Chốt và bàn giao ca' }).click();
    await expect(counter.getByText(/Ca trước ·/)).toBeVisible();
    await customer.bringToFront();
    await expect(
      chat.getByText('Cuộc trò chuyện đã kết thúc. Tin nhắn đã được xóa.'),
    ).toBeVisible();
    await expect(chat.getByText(chatReply, { exact: true })).toHaveCount(0);
    await expect(chat.getByRole('textbox')).toHaveCount(0);
    await chat.getByRole('link', { name: 'Hộp thư', exact: true }).click();
    await expect(customer.getByText('Chưa có cuộc trò chuyện.')).toBeVisible();
    await picker.bringToFront();
    await expect(staffChat.getByRole('textbox')).toHaveCount(0);
    await expect(pickerInbox.getByText(chatReply, { exact: true })).toHaveCount(0);
    await customer.bringToFront();
    await customer.getByRole('link', { name: 'Đơn của tôi', exact: true }).click();
    await customer
      .locator('.retail-order-card')
      .filter({ hasText: orderId.slice(0, 8).toUpperCase() })
      .click();
    await expect(customer.getByText('Túi hàng đã đến tay bạn.', { exact: true })).toBeVisible();
    await expect(
      customer.getByRole('link', { name: 'Chat với cửa hàng', exact: true }),
    ).toHaveCount(0);
    const comment = `Nhận hàng đúng giờ ${stamp}`;
    const review = customer.getByRole('region', { name: 'Đánh giá cửa hàng', exact: true });
    await expect(review.getByRole('button', { name: 'Gửi đánh giá' })).toBeDisabled();
    await review.getByRole('radio', { name: '5 sao', exact: true }).check();
    await review.getByLabel('Nhận xét (tùy chọn)').fill(comment);
    await review.getByRole('button', { name: 'Gửi đánh giá' }).click();
    await expect(review.getByText(comment, { exact: true })).toBeVisible();
    await review.getByRole('button', { name: 'Sửa đánh giá' }).click();
    await expect(review.getByRole('radio', { name: '5 sao', exact: true })).toBeChecked();
    await review.getByRole('radio', { name: '4 sao', exact: true }).check();
    await review.getByRole('button', { name: 'Lưu đánh giá' }).click();
    await expect(review.getByRole('img', { name: '4 trên 5 sao' })).toBeVisible();
    await customer.getByRole('link', { name: 'Tiếp tục mua sắm' }).click();
    const summary = customer.getByRole('region', { name: 'Đánh giá cửa hàng', exact: true });
    await expect(summary).toContainText('4,0/5');
    await expect(summary).toContainText('1 lượt đánh giá');
    await summary.getByRole('button', { name: 'Xem đánh giá', exact: true }).click();
    const publicReviews = customer.getByRole('dialog', { name: 'Đánh giá về ShopGo Demo 2' });
    await expect(publicReviews.getByText(comment, { exact: true })).toBeVisible();
    await expect(publicReviews.getByText('Khách đã nhận hàng', { exact: true })).toBeVisible();
    await customer.screenshot({ path: 'test-results/store-reviews-mobile.png' });
    await publicReviews.getByRole('button', { name: 'Đóng', exact: true }).click();
    await manager.getByRole('button', { name: 'Tin nhắn', exact: true }).click();
    await expect(manager.getByText('Chưa có cuộc trò chuyện.')).toBeVisible();
    await manager.getByRole('button', { name: 'Đánh giá', exact: true }).click();
    await manager.getByRole('button', { name: 'Xem đánh giá', exact: true }).click();
    const managerReviews = manager.getByRole('dialog', { name: 'Đánh giá về ShopGo Demo 2' });
    await expect(managerReviews.getByText(comment, { exact: true })).toBeVisible();
    await managerReviews.getByRole('button', { name: 'Đóng', exact: true }).click();
    await manager.getByRole('button', { name: 'Tồn kho', exact: true }).click();
    await manager.getByLabel('Tìm tồn kho', { exact: true }).fill(name);
    const row = manager.getByRole('row').filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row.getByRole('cell').nth(1)).toHaveText('3');
    await expect(row.getByRole('cell').nth(2)).toHaveText('0');
    await expect(row.getByRole('cell').nth(3)).toHaveText('3');
    await manager.screenshot({ path: 'test-results/manager-inventory.png', fullPage: true });
    await row.getByRole('button', { name: 'Vị trí kệ và lô' }).click();
    await shelf.getByText('Thêm lô hàng', { exact: true }).click();
    await shelf.getByLabel('Nguồn hàng').selectOption('ON_HAND');
    await shelf.getByLabel('Mã lô', { exact: true }).fill('TAO-A1');
    await shelf
      .getByLabel('Hạn sử dụng của lô')
      .fill(new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10));
    await shelf.getByLabel('Số lượng của lô').fill('1');
    await shelf.getByLabel('Giá giảm riêng').fill('18000');
    await shelf.getByRole('button', { name: 'Lưu lô hàng' }).click();
    await expect(shelf.getByText(/Lô TAO-A1 · Hạn/)).toBeVisible();
    await shelf.getByRole('button', { name: 'Đóng' }).click();
    await customer.getByRole('link', { name: 'Đơn của tôi', exact: true }).click();
    await customer
      .locator('.retail-order-card')
      .filter({ hasText: orderId.slice(0, 8).toUpperCase() })
      .click();
    await customer.getByRole('button', { name: 'Mua lại tại cửa hàng này' }).click();
    const reorder = customer.getByRole('dialog', { name: 'Mua lại tại cửa hàng này' });
    await expect(reorder.getByRole('checkbox', { name: /TAO-A1/ })).toBeChecked();
    await expect(reorder.getByText(/Thêm 1 × 18.000/)).toBeVisible();
    await reorder.getByRole('button', { name: 'Thêm món đã chọn vào giỏ' }).click();
    await expect(customer).toHaveURL(/\/gio-hang$/);
    await expect(customer.locator('.retail-cart-copy')).toContainText('TAO-A1');
    await customer.getByRole('link', { name: 'ShopGo trang chủ' }).click();
    await customer.getByLabel('Tìm sản phẩm', { exact: true }).fill(name);
    await customer.getByRole('button', { name, exact: true }).click();
    const lotDialog = customer.getByRole('dialog', { name, exact: true });
    await lotDialog.getByLabel('Số lượng muốn mua').fill('2');
    await lotDialog.getByRole('button', { name: 'Xem lô và giá' }).click();
    // The discounted unit is already in the cart from buy-again.
    await expect(lotDialog.getByText(/Tổng 50.000/)).toBeVisible();
    await lotDialog.getByRole('button', { name: 'Thêm các lô đã chọn vào giỏ' }).click();
    await expect(customer).toHaveURL(/\/gio-hang$/);
    await expect(customer.locator('.retail-cart-copy').filter({ hasText: 'TAO-A1' })).toBeVisible();
    await customer.getByRole('link', { name: 'ShopGo trang chủ' }).click();
    await customer.route('**/api/v1/cart?*', (route) => route.abort());
    await customer.bringToFront();
    await customer.getByRole('link', { name: /Giỏ hàng/ }).click();
    await expect(customer.locator('.error-box')).toContainText('Chưa kết nối được cửa hàng');
  } finally {
    for (const context of contexts) await context.close();
  }
});
