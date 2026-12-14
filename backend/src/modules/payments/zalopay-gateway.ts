import { z } from 'zod';
import { constantEqual, hmac } from '../../common/crypto';
import { fail } from '../../common/errors';
import { Env } from '../../config/env';

const receipt = z.object({
  amount: z.number().int().positive(),
  zp_trans_id: z.string().regex(/^[1-9]\d{0,19}$/),
});

// ZaloPay transaction identifiers are int64. Preserve their original digits on Node 22.
function parseGatewayJson(text: string) {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
    key === 'zp_trans_id' && typeof value === 'number' ? (context?.source ?? String(value)) : value,
  );
}

async function post(env: Env, path: string, body: object) {
  const base =
    env.ZALOPAY_ENV === 'production'
      ? 'https://openapi.zalopay.vn'
      : 'https://sb-openapi.zalopay.vn';
  try {
    const res = await fetch(base + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(7500),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return parseGatewayJson(await res.text());
  } catch {
    /* A timeout is an unknown outcome. Reconcile through the query API. */
  }
  fail('ZALOPAY_UNAVAILABLE', 'Chưa kết nối được với ZaloPay. Vui lòng thử lại.', 503);
}

export async function createZaloPayCheckout(
  env: Env,
  order: {
    reference: string;
    userId: string;
    orderId: string;
    amount: number;
    expiresAt: Date;
  },
) {
  const now = Date.now();
  const seconds = Math.floor((order.expiresAt.getTime() - now) / 1000);
  if (seconds < 300)
    fail(
      'PAYMENT_WINDOW_TOO_SHORT',
      'Còn dưới 5 phút giữ hàng. Vui lòng đặt lại đơn để mở phiên ZaloPay mới.',
      409,
    );
  const embed = JSON.stringify({
    redirecturl: env.SHOPGO_PUBLIC_ORIGIN + '/don-hang/' + order.orderId,
    preferred_payment_method: [],
  });
  const app = Number(env.ZALOPAY_APP_ID);
  const signed = [app, order.reference, order.userId, order.amount, now, embed, '[]'].join('|');
  const response = await post(env, '/v2/create', {
    app_id: app,
    app_trans_id: order.reference,
    app_user: order.userId,
    amount: order.amount,
    app_time: now,
    item: '[]',
    embed_data: embed,
    bank_code: '',
    description: 'Thanh toán đơn ShopGo ' + order.orderId,
    expire_duration_seconds: seconds,
    callback_url: env.SHOPGO_PUBLIC_ORIGIN + '/api/v1/payments/zalopay/callback',
    mac: hmac(env.ZALOPAY_KEY1!, signed),
  });
  if (
    response?.return_code !== 1 ||
    typeof response.order_url !== 'string' ||
    !URL.canParse(response.order_url)
  )
    fail('ZALOPAY_CREATE_FAILED', 'ZaloPay chưa cấp liên kết thanh toán. Vui lòng thử lại.', 502);
  const url = new URL(response.order_url);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.endsWith('.zalopay.vn')
  )
    fail('ZALOPAY_INVALID_LINK', 'Liên kết thanh toán ZaloPay không hợp lệ.', 502);
  return url.href;
}

export function readZaloPayCallback(env: Env, body: unknown) {
  const envelope = z
    .object({ type: z.literal(1), data: z.string(), mac: z.string().regex(/^[a-fA-F0-9]{64}$/) })
    .safeParse(body);
  if (
    !envelope.success ||
    !constantEqual(hmac(env.ZALOPAY_KEY2!, envelope.data.data), envelope.data.mac.toLowerCase())
  )
    return null;
  try {
    const result = receipt
      .extend({
        app_id: z.literal(Number(env.ZALOPAY_APP_ID)),
        app_trans_id: z.string().min(1).max(40),
      })
      .safeParse(parseGatewayJson(envelope.data.data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function queryZaloPay(env: Env, reference: string) {
  const app = Number(env.ZALOPAY_APP_ID);
  const response = await post(env, '/v2/query', {
    app_id: app,
    app_trans_id: reference,
    mac: hmac(env.ZALOPAY_KEY1!, [app, reference, env.ZALOPAY_KEY1].join('|')),
  });
  if (response?.return_code === 1) return { paid: receipt.parse(response), expired: false };
  return {
    paid: null,
    expired: response?.return_code === 2 && [-54, -101].includes(response.sub_return_code),
  };
}
