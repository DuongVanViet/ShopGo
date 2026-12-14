import { expect, test } from '@playwright/test';

test('Mầm searches across stores, scopes chat to a store and confirms a real cart proposal', async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(process.env.E2E_ALLOW_MUTATIONS !== '1', 'Requires the local disposable QA database.');
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
  const email = `mam-${crypto.randomUUID()}@example.test`;
  const password = 'ShopGo-mascot-test-2026!';
  const register = await request.post('/api/v1/auth/register', {
    data: {
      accountType: 'USER',
      name: 'Khách thử Mầm',
      email,
      password,
    },
  });
  expect(register.status()).toBe(201);

  await page.setViewportSize({ width: 360, height: 760 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  const launcher = page.getByRole('button', { name: 'Trò chuyện với Mầm, trợ lý ShopGo' });
  await expect(launcher).toHaveCount(0);
  await page.getByLabel('Số điện thoại hoặc email', { exact: true }).fill(email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập tài khoản' }).click();
  await launcher.click();
  const chat = page.getByRole('dialog', { name: 'Mầm', exact: true });
  await expect(chat.getByText('Chào bạn, mình là Mầm!')).toBeVisible();
  const ask = async (message: string) => {
    await chat.getByLabel('Tin nhắn cho Mầm').fill(message);
    await chat.getByLabel('Gửi cho Mầm').click();
  };
  await ask('Chào Mầm, bạn tên gì vậy?');
  await expect(chat.getByText(/Mình tên là Mầm, trợ lý mua sắm/)).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Chọn cửa hàng', exact: true })).toHaveCount(0);
  await ask('Mình tên là An nhé.');
  await expect(chat.getByText(/Rất vui được gặp An/)).toBeVisible();
  await ask('Bạn có nhớ tên mình không?');
  await expect(chat.getByText(/Bạn giới thiệu với mình là An/)).toBeVisible();
  await ask('Bạn nói tiếng việt được không?');
  await expect(chat.getByText(/Mình nói tiếng Việt được/)).toBeVisible();
  await ask('Bạn hãy cho tôi biết quy trình để mua hàng đi');
  await expect(chat.getByText(/Chọn khung giờ nhận hàng còn trống/)).toBeVisible();
  await expect(chat.getByRole('link', { name: /Các bước mua hàng trên ShopGo/ })).toHaveAttribute(
    'href',
    '/huong-dan#mua-hang',
  );
  await ask('Rồi sau đó làm gì?');
  await expect(chat.getByRole('link', { name: /Theo dõi đơn và liên hệ/ })).toHaveAttribute(
    'href',
    '/huong-dan#theo-doi-don',
  );
  await ask('Liệt kê 3 lịch sử mua hàng gần đây nhất của tôi');
  await expect(chat.getByText(/Mình chưa thấy đơn đã nhận nào trong tài khoản/)).toBeVisible();
  await expect(chat.getByRole('link', { name: 'Xem đơn hàng của tôi' })).toHaveAttribute(
    'href',
    '/don-hang',
  );
  await expect(chat.getByLabel('Đường hoặc quận')).toHaveCount(0);
  expect(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await expect
    .poll(() => launcher.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await chat.getByRole('button', { name: 'Tìm sản phẩm' }).click();
  await chat.getByLabel('Tên sản phẩm cần tìm').fill('Gạo');
  await chat.getByLabel('Gửi cho Mầm').click();
  await expect(chat.getByRole('link', { name: /Gạo.*ShopGo Demo/ }).first()).toHaveAttribute(
    'href',
    /\/cua-hang\/.+\/san-pham\/.+/,
  );
  await page.keyboard.press('Escape');
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(chat.getByText(/Đây là những món còn hàng/)).toBeVisible();
  await chat.getByLabel('Quay lại trò chuyện').click();
  await chat.getByRole('button', { name: 'Đơn của tôi' }).click();
  await expect(chat.getByText('Bạn chưa có đơn hàng trên ShopGo.')).toBeVisible();

  const question = 'Mua 1 Gạo Demo 4 dưới 300k';
  await chat.getByLabel('Tin nhắn cho Mầm').fill(question);
  await chat.getByLabel('Gửi cho Mầm').click();
  await chat.getByRole('button', { name: 'Chọn cửa hàng', exact: true }).click();
  const picker = page.getByRole('dialog', { name: /^(Chọn|Đổi) cửa hàng$/ });
  await picker.getByRole('button', { name: /ShopGo Demo 1/ }).click();
  await expect(chat.getByLabel('Tin nhắn cho Mầm')).toHaveValue(question);
  const messages = '**/api/v1/assistant/conversations/*/messages';
  const pendingReply = page.waitForResponse(
    (res) => res.url().endsWith('/messages') && res.request().method() === 'POST',
  );
  await chat.getByLabel('Gửi cho Mầm').click();
  const response = await pendingReply;
  expect(response.status()).toBe(201);
  const { proposal, modelVersion } = (await response.json()).data;
  expect(modelVersion).toBe('shopgo-catalog-v1');
  expect(proposal.addedTotal).toBe(40000);
  await expect(chat.getByText('Theo danh mục của cửa hàng')).toBeVisible();
  const apply = chat.getByRole('button', { name: 'Xác nhận thêm vào giỏ' });
  await expect(apply).toBeVisible();
  await expect(page.getByTestId('cart-count')).toHaveText('0');
  await apply.click();
  await expect(chat.getByText('Đã thêm các món bạn xác nhận vào giỏ.')).toBeVisible();
  await expect(page.getByTestId('cart-count')).toHaveText('1');
  await expect(apply).toHaveCount(0);

  await chat.getByLabel('Tin nhắn cho Mầm').fill('Tìm Gạo Demo 4 dưới 45k');
  await chat.getByLabel('Gửi cho Mầm').click();
  await expect(chat.getByRole('link', { name: /Gạo Demo 4.*ShopGo Demo 1/ })).toHaveAttribute(
    'href',
    /\/cua-hang\/.+\/san-pham\/.+/,
  );
  await expect(apply).toHaveCount(0);

  const waiting = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  await ask('Gần đây có cửa hàng nào còn gạo?');
  const nearby = chat.locator('.mam-action').last();
  await nearby.getByLabel('Đường hoặc quận').fill('ShopGo Demo 2');
  await nearby.getByRole('button', { name: 'Tìm theo địa chỉ' }).click();
  await expect(nearby.getByRole('link', { name: /ShopGo Demo 2/ }).first()).toBeVisible();
  await ask('Nhắc mua gạo mỗi 14 ngày');
  const reminder = chat.locator('.mam-action').last();
  await expect(reminder.getByLabel('Nhắc lại sau (ngày)')).toHaveValue('14');
  await reminder.getByRole('button', { name: 'Lưu lịch nhắc' }).click();
  await expect(reminder.getByRole('status')).toContainText('Đã lưu lịch');
  await ask('Xem lịch nhắc');
  await chat.getByRole('button', { name: 'Hủy lịch', exact: true }).click();
  await expect(chat.getByText(/Đã hủy lịch nhắc gạo/)).toBeVisible();
  await ask('Compare Gạo Demo 4 and Gạo Demo 9');
  await expect(chat.getByRole('link', { name: /Gạo Demo 9/ }).first()).toBeVisible();
  await ask('Đặt lại đơn tuần trước');
  await expect(chat.getByText('Bạn chưa có đơn đã nhận phù hợp để mua lại.')).toBeVisible();

  await page.evaluate(() => {
    let reads = 0;
    Object.defineProperty(window, 'SpeechRecognition', {
      configurable: true,
      value: class {
        onresult?: (event: unknown) => void;
        onend?: () => void;
        start() {
          setTimeout(() => {
            const transcript = ++reads === 1 ? 'Find rice under 50k' : 'hai hộp sữa một gói mì';
            this.onresult?.({ results: [[{ transcript }]] });
            this.onend?.();
          }, 0);
        }
        stop() {
          this.onend?.();
        }
        abort() {
          this.onend?.();
        }
      },
    });
  });
  await chat.getByRole('button', { name: 'Tiện ích mua sắm · Giọng nói và ảnh' }).click();
  await chat.getByLabel('Ngôn ngữ đọc').selectOption('en-US');
  await chat.getByRole('button', { name: 'Đọc bằng micro' }).click();
  await expect(chat.getByLabel('Tin nhắn cho Mầm')).toHaveValue('Find rice under 50k');
  await chat.getByLabel('Ngôn ngữ đọc').selectOption('vi-VN');
  await chat.getByRole('button', { name: 'Đọc bằng micro' }).click();
  await expect(chat.getByLabel('Tin nhắn cho Mầm')).toHaveValue('Mua 2 hộp sữa, 1 gói mì');
  await expect(page.getByTestId('cart-count')).toHaveText('1');
  await chat.getByRole('button', { name: 'Tiện ích mua sắm · Giọng nói và ảnh' }).click();
  await page.route(
    messages,
    async (route) => {
      waiting.resolve();
      await release.promise;
      await route.fulfill({ json: { data: { answer: 'Phản hồi của cửa hàng cũ', proposal } } });
    },
    { times: 1 },
  );
  await chat.getByLabel('Tin nhắn cho Mầm').fill('Lập một giỏ khác');
  await chat.getByLabel('Gửi cho Mầm').click();
  await waiting.promise;
  try {
    await chat.getByRole('button', { name: 'ShopGo Demo 1', exact: true }).click();
    await picker.getByRole('button', { name: /ShopGo Demo 2/ }).click();
  } finally {
    release.resolve();
  }
  await expect(chat.getByRole('button', { name: 'ShopGo Demo 2', exact: true })).toBeVisible();
  await expect(chat.getByText('Chào bạn, mình là Mầm!')).toBeVisible();
  await expect(apply).toHaveCount(0);
  await expect(page.getByTestId('cart-count')).toHaveText('0');
  await chat.getByRole('link', { name: 'Lập giỏ' }).click();
  await expect(page).toHaveURL(/\/tro-ly$/);
  await expect(chat).toHaveCount(0);
  await page.goto('/huong-dan#mua-hang');
  await expect(page.locator('#mua-hang')).toContainText('đặt cọc 15%');
  await expect(page.locator('#giao-hang')).toContainText('Sắp ra mắt');
});
