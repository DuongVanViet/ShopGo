import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Db, one, rows } from '../../database/db';
import { ENV, Env } from '../../config/env';
import { Actor } from '../../common/context';
import { expected, ownOrder, storeAccess } from '../../common/access';
import { constantEqual, hash, hmac } from '../../common/crypto';
import { fail, must } from '../../common/errors';
import { audit } from '../../common/events';
import { idempotent } from '../../common/idempotency';
import { orderView, refundPaid, releaseOrder, state, transition } from '../orders/order-domain';
import { createZaloPayCheckout, queryZaloPay, readZaloPayCallback } from './zalopay-gateway';

@Injectable()
export class PaymentsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}
  private sandbox() {
    if (this.env.PAYMENT_MODE !== 'sandbox' || this.env.NODE_ENV === 'production')
      fail('PAYMENT_UNAVAILABLE', 'Chưa cấu hình cổng thanh toán thật.', 503);
  }
  attempt(
    actor: Actor,
    orderId: string,
    input: { expectedVersion: number },
    key: string | undefined,
  ) {
    if (this.env.PAYMENT_MODE === 'zalopay') return this.zaloPayAttempt(actor, orderId, input, key);
    this.sandbox();
    return this.db.tx((tx) =>
      idempotent(tx, actor.id, `payment.attempt:${orderId}`, key, input, async () => {
        const order = await ownOrder(tx, actor, orderId, true);
        expected(order, input.expectedVersion);
        state(order, ['PENDING_PAYMENT']);
        const valid = await one(
          tx,
          'SELECT expires_at>clock_timestamp() AS valid FROM orders WHERE id=$1',
          [orderId],
        );
        if (!valid!.valid) fail('ORDER_EXPIRED', 'Đơn đã hết hạn thanh toán.', 410);
        const active = await one(
          tx,
          "SELECT * FROM payment_attempts WHERE order_id=$1 AND provider='sandbox' AND status='PENDING' ORDER BY created_at DESC LIMIT 1",
          [orderId],
        );
        const attempt =
          active ??
          (await one(
            tx,
            "INSERT INTO payment_attempts(order_id,provider,provider_reference,amount,status) VALUES($1,'sandbox',$2,$3,'PENDING') RETURNING *",
            [orderId, randomUUID(), order.amount_due_now],
          ));
        return {
          ...attempt,
          sandbox: true,
          instructions:
            'Local simulator only. Send a signed sandbox webhook; this does not collect real money.',
        };
      }),
    );
  }
  private async zaloPayAttempt(
    actor: Actor,
    orderId: string,
    input: { expectedVersion: number },
    key: string | undefined,
  ) {
    const attempt = await this.db.tx(async (tx) => {
      const order = await ownOrder(tx, actor, orderId, true);
      expected(order, input.expectedVersion);
      state(order, ['PENDING_PAYMENT']);
      if (order.expires_at <= new Date()) fail('ORDER_EXPIRED', 'Đơn đã hết hạn thanh toán.', 410);
      // Bind retries to this order and version. Only a persisted checkout URL may reach the client.
      await idempotent(tx, actor.id, 'payment.zalopay:' + orderId, key, input, async () => ({
        orderId,
      }));
      const current = await one(
        tx,
        `SELECT *,created_at > clock_timestamp()-interval '15 seconds' AS creating
        FROM payment_attempts WHERE order_id=$1 AND provider='zalopay' AND gateway_environment=$2 AND gateway_app_id=$3
        AND status IN ('PENDING','INITIATED') ORDER BY created_at DESC LIMIT 1`,
        [orderId, this.env.ZALOPAY_ENV, this.env.ZALOPAY_APP_ID],
      );
      if (current?.checkout_url) return { payment: current, expiresAt: order.expires_at };
      if (current?.creating)
        fail(
          'PAYMENT_INITIALIZING',
          'ZaloPay đang mở phiên thanh toán. Vui lòng thử lại sau ít giây.',
          409,
        );
      if (order.expires_at.getTime() - Date.now() < 300000)
        fail(
          'PAYMENT_WINDOW_TOO_SHORT',
          'Còn dưới 5 phút giữ hàng. Vui lòng đặt lại đơn để mở phiên ZaloPay mới.',
          409,
        );
      const payment = must(
        await one(
          tx,
          `INSERT INTO payment_attempts(order_id,provider,provider_reference,amount,status,
        gateway_environment,gateway_app_id,next_query_at)
        VALUES ($1,'zalopay',to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYMMDD') || '_' || $2,$3,
        'INITIATED',$4,$5,now()+interval '1 minute') RETURNING *`,
          [
            orderId,
            randomUUID().replace(/-/g, ''),
            order.amount_due_now,
            this.env.ZALOPAY_ENV,
            this.env.ZALOPAY_APP_ID,
          ],
        ),
      );
      return { payment, expiresAt: order.expires_at };
    });
    const p = attempt.payment;
    let url: string = p.checkout_url;
    if (!url) {
      url = await createZaloPayCheckout(this.env, {
        reference: p.provider_reference,
        amount: p.amount,
        userId: actor.id,
        orderId,
        expiresAt: attempt.expiresAt,
      });
      await this.db.tx(async (tx) => {
        const order = await ownOrder(tx, actor, orderId, true);
        state(order, ['PENDING_PAYMENT']);
        const persisted = await one(
          tx,
          `UPDATE payment_attempts SET status='PENDING',checkout_url=$2 WHERE id=$1
          AND status='INITIATED' AND clock_timestamp() < $3::timestamptz
          AND id=(SELECT id FROM payment_attempts WHERE order_id=$4 AND provider='zalopay' ORDER BY created_at DESC,id DESC LIMIT 1)
          RETURNING id`,
          [p.id, url, order.expires_at, orderId],
        );
        if (!persisted)
          fail(
            'PAYMENT_ATTEMPT_CHANGED',
            'Phiên thanh toán đã thay đổi. Vui lòng tải lại đơn hàng.',
            409,
          );
      });
    }
    return {
      id: p.id,
      provider: 'zalopay',
      providerReference: p.provider_reference,
      amount: p.amount,
      status: 'PENDING',
      checkoutUrl: url,
      gatewayEnvironment: this.env.ZALOPAY_ENV,
    };
  }
  private recordZaloPay(reference: string, receipt: { amount: number; zp_trans_id: string }) {
    const eventId = [this.env.ZALOPAY_ENV, this.env.ZALOPAY_APP_ID, receipt.zp_trans_id].join(':');
    return this.recordPayment(
      'zalopay',
      { eventId, reference, amount: receipt.amount, currency: 'VND', status: 'PAID' },
      hash(JSON.stringify([eventId, reference, receipt.amount])),
      receipt.zp_trans_id,
    );
  }
  async zaloPayCallback(body: unknown) {
    if (this.env.PAYMENT_MODE !== 'zalopay')
      return { return_code: -1, return_message: 'Gateway disabled' };
    const verified = readZaloPayCallback(this.env, body);
    if (!verified) return { return_code: -1, return_message: 'Invalid callback' };
    try {
      await this.recordZaloPay(verified.app_trans_id, verified);
      return { return_code: 1, return_message: 'Success' };
    } catch {
      console.warn(
        JSON.stringify({
          job: 'zalopay-callback',
          reference: verified.app_trans_id,
          status: 'unprocessed',
        }),
      );
      return { return_code: 0, return_message: 'Payment not processed' };
    }
  }
  async reconcileZaloPay() {
    if (this.env.PAYMENT_MODE !== 'zalopay') return;
    const due = await rows(
      this.db.pool,
      `WITH due AS (
      SELECT id FROM payment_attempts WHERE provider='zalopay' AND status IN ('INITIATED','PENDING') AND next_query_at<=now()
      AND gateway_environment=$1 AND gateway_app_id=$2 ORDER BY next_query_at LIMIT 8 FOR UPDATE SKIP LOCKED
    ) UPDATE payment_attempts p SET next_query_at=now()+CASE WHEN p.created_at<now()-interval '1 day'
      THEN interval '1 hour' ELSE interval '1 minute' END FROM due WHERE p.id=due.id RETURNING p.id,p.provider_reference`,
      [this.env.ZALOPAY_ENV, this.env.ZALOPAY_APP_ID],
    );
    await Promise.all(
      due.map(async (p) => {
        try {
          const result = await queryZaloPay(this.env, p.provider_reference);
          if (result.paid) await this.recordZaloPay(p.provider_reference, result.paid);
          else if (result.expired)
            await this.db.pool.query(
              `UPDATE payment_attempts p SET status='EXPIRED',next_query_at=NULL
          FROM orders o WHERE p.id=$1 AND p.order_id=o.id AND o.expires_at<now()
          AND p.status IN ('INITIATED','PENDING')`,
              [p.id],
            );
        } catch {
          console.warn(
            JSON.stringify({
              job: 'zalopay-query',
              reference: p.provider_reference,
              status: 'retry',
            }),
          );
        }
      }),
    );
  }
  confirmSandboxPayment(
    actor: Actor,
    orderId: string,
    attemptId: string,
    input: { expectedVersion: number },
    key: string | undefined,
    requestId: string,
  ) {
    this.sandbox();
    return this.db.tx((tx) =>
      idempotent(
        tx,
        actor.id,
        `payment.sandbox.confirm:${orderId}:${attemptId}`,
        key,
        input,
        async () => {
          const order = await ownOrder(tx, actor, orderId, true);
          expected(order, input.expectedVersion);
          state(order, ['PENDING_PAYMENT']);
          const payment = must(
            await one(
              tx,
              `SELECT * FROM payment_attempts
               WHERE id=$1 AND order_id=$2 AND provider='sandbox' FOR UPDATE`,
              [attemptId, orderId],
            ),
            'PAYMENT_ATTEMPT_NOT_FOUND',
            'Không tìm thấy lần thanh toán mô phỏng.',
            404,
          );
          if (payment.status !== 'PENDING')
            fail('PAYMENT_ATTEMPT_NOT_PENDING', 'Lần thanh toán không còn ở trạng thái chờ.', 409);
          if (payment.amount !== order.amount_due_now)
            fail('PAYMENT_AMOUNT_MISMATCH', 'Số tiền thanh toán không khớp đơn hàng.', 422);
          const valid = await one(
            tx,
            'SELECT expires_at>clock_timestamp() AS valid FROM orders WHERE id=$1',
            [orderId],
          );
          if (!valid!.valid) fail('ORDER_EXPIRED', 'Đơn đã hết hạn thanh toán.', 410);
          await tx.query(
            "UPDATE payment_attempts SET status='PAID',paid_at=clock_timestamp() WHERE id=$1",
            [payment.id],
          );
          await tx.query(
            "UPDATE inventory_reservations SET status='COMMITTED' WHERE order_id=$1 AND status='ACTIVE'",
            [order.id],
          );
          const updated = await transition(
            tx,
            order,
            'CONFIRMED',
            actor.id,
            requestId,
            'Thanh toán mô phỏng được người đặt đơn xác nhận',
          );
          await audit(
            tx,
            actor.id,
            'payment.sandbox_owner_confirm',
            'payment',
            payment.id,
            requestId,
            { orderId, amount: payment.amount },
          );
          return orderView(tx, updated);
        },
      ),
    );
  }
  async webhook(
    provider: string,
    raw: Buffer,
    timestamp: string | undefined,
    signature: string | undefined,
    input: {
      eventId: string;
      reference: string;
      merchant: string;
      amount: number;
      currency: 'VND';
      status: 'PAID' | 'FAILED';
    },
  ) {
    this.sandbox();
    if (provider !== 'sandbox')
      fail('PROVIDER_UNSUPPORTED', 'Nhà cung cấp chưa được tích hợp.', 404);
    if (
      !timestamp ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !signature ||
      !constantEqual(
        hmac(this.env.PAYMENT_WEBHOOK_SECRET!, `${timestamp}.${raw.toString('utf8')}`),
        signature,
      )
    ) {
      fail('WEBHOOK_SIGNATURE_INVALID', 'Webhook không hợp lệ.', 401);
    }
    if (input.merchant !== 'shopgo-local')
      fail('PAYMENT_AMOUNT_MISMATCH', 'Merchant không khớp.', 422);
    return this.recordPayment(provider, input, hash(raw.toString('utf8')));
  }
  private recordPayment(
    provider: string,
    input: {
      eventId: string;
      reference: string;
      amount: number;
      currency: 'VND';
      status: 'PAID' | 'FAILED';
    },
    digest: string,
    gatewayTransaction?: string,
  ) {
    return this.db.tx(async (tx) => {
      const order = must(
        await one(
          tx,
          'SELECT o.* FROM orders o JOIN payment_attempts p ON p.order_id=o.id WHERE p.provider=$1 AND p.provider_reference=$2 FOR UPDATE OF o',
          [provider, input.reference],
        ),
      );
      const payment = must(
        await one(
          tx,
          'SELECT * FROM payment_attempts WHERE provider=$1 AND provider_reference=$2 FOR UPDATE',
          [provider, input.reference],
        ),
      );
      if (
        (provider === 'zalopay' &&
          (payment.gateway_app_id !== this.env.ZALOPAY_APP_ID ||
            payment.gateway_environment !== this.env.ZALOPAY_ENV ||
            (payment.gateway_transaction_id &&
              payment.gateway_transaction_id !== gatewayTransaction))) ||
        input.amount !== payment.amount ||
        payment.amount !== order.amount_due_now ||
        input.currency !== payment.currency
      )
        fail('PAYMENT_AMOUNT_MISMATCH', 'Merchant, số tiền hoặc tiền tệ không khớp.', 422);
      const previous = await one(
        tx,
        'SELECT * FROM payment_webhook_inbox WHERE provider=$1 AND provider_event_id=$2',
        [provider, input.eventId],
      );
      if (previous) {
        if (previous.payload_hash !== digest)
          fail('WEBHOOK_EVENT_CONFLICT', 'Sự kiện trùng ID nhưng khác nội dung.');
        return { accepted: true, duplicate: true };
      }
      await tx.query(
        'INSERT INTO payment_webhook_inbox(provider,provider_event_id,payload_hash,processed_at) VALUES($1,$2,$3,clock_timestamp())',
        [provider, input.eventId, digest],
      );
      if (payment.status === 'PAID') return { accepted: true };
      if (input.status === 'FAILED') {
        await tx.query("UPDATE payment_attempts SET status='FAILED' WHERE id=$1", [payment.id]);
        return { accepted: true };
      }
      await tx.query(
        "UPDATE payment_attempts SET status='PAID',paid_at=clock_timestamp(),gateway_transaction_id=$2,next_query_at=NULL WHERE id=$1",
        [payment.id, gatewayTransaction ?? null],
      );
      const inTime = await one(
        tx,
        'SELECT expires_at>clock_timestamp() AS valid FROM orders WHERE id=$1',
        [order.id],
      );
      if (order.status === 'PENDING_PAYMENT' && inTime!.valid) {
        await tx.query(
          "UPDATE inventory_reservations SET status='COMMITTED' WHERE order_id=$1 AND status='ACTIVE'",
          [order.id],
        );
        await transition(
          tx,
          order,
          'CONFIRMED',
          null,
          input.eventId,
          provider === 'zalopay'
            ? 'ZaloPay đã xác nhận thanh toán'
            : 'Thanh toán sandbox được xác minh',
        );
      } else if (order.status === 'PENDING_PAYMENT') {
        await releaseOrder(tx, order, 'EXPIRED', null, input.eventId, 'Thanh toán đến muộn');
      } else if (['CANCELLED', 'EXPIRED'].includes(order.status)) {
        await refundPaid(tx, order.id, 'Thanh toán sau khi đơn kết thúc');
      } else {
        if (payment.amount > 0)
          await tx.query(
            "INSERT INTO refunds(payment_attempt_id,amount,reason,status) VALUES($1,$2,'Thu dư từ payment attempt khác','REQUESTED')",
            [payment.id, payment.amount],
          );
      }
      await audit(
        tx,
        null,
        'payment.' + provider + '_verified',
        'payment',
        payment.id,
        input.eventId,
        {
          amount: payment.amount,
        },
      );
      return { accepted: true };
    });
  }
  refund(
    actor: Actor,
    storeId: string,
    input: { paymentId: string; amount: number; reason: string },
    key: string | undefined,
    requestId: string,
  ) {
    if (!actor.can_refund) fail('FORBIDDEN', 'Chưa được cấp quyền hoàn tiền.', 403);
    return this.db.tx(async (tx) => {
      await storeAccess(tx, actor, storeId, ['MANAGER']);
      return idempotent(tx, actor.id, `refund.create:${storeId}`, key, input, async () => {
        const payment = must(
          await one(
            tx,
            "SELECT p.* FROM payment_attempts p JOIN orders o ON o.id=p.order_id WHERE p.id=$1 AND o.store_id=$2 AND p.status='PAID' FOR UPDATE OF p",
            [input.paymentId, storeId],
          ),
        );
        const used = await one(
          tx,
          "SELECT COALESCE(sum(amount),0)::bigint AS total FROM refunds WHERE payment_attempt_id=$1 AND status IN ('REQUESTED','PROCESSING','SUCCEEDED')",
          [payment.id],
        );
        if (used!.total + input.amount > payment.amount)
          fail('REFUND_EXCEEDS_PAYMENT', 'Số tiền hoàn vượt phần có thể hoàn.', 422);
        const refund = must(
          await one(
            tx,
            "INSERT INTO refunds(payment_attempt_id,amount,reason,status) VALUES($1,$2,$3,'REQUESTED') RETURNING *",
            [payment.id, input.amount, input.reason],
          ),
        );
        await audit(tx, actor.id, 'refund.request', 'refund', refund.id, requestId, {
          amount: input.amount,
          reason: input.reason,
        });
        return refund;
      });
    });
  }
  confirmSandboxRefund(
    actor: Actor,
    storeId: string,
    refundId: string,
    key: string | undefined,
    requestId: string,
  ) {
    this.sandbox();
    if (!actor.can_refund) fail('FORBIDDEN', 'Chưa được cấp quyền hoàn tiền.', 403);
    return this.db.tx(async (tx) => {
      await storeAccess(tx, actor, storeId, ['MANAGER']);
      return idempotent(tx, actor.id, `refund.sandbox:${refundId}`, key, {}, async () => {
        const refund = must(
          await one(
            tx,
            `SELECT r.* FROM refunds r JOIN payment_attempts p ON p.id=r.payment_attempt_id JOIN orders o ON o.id=p.order_id
          WHERE r.id=$1 AND o.store_id=$2 AND p.provider='sandbox' FOR UPDATE OF r`,
            [refundId, storeId],
          ),
        );
        if (refund.status !== 'REQUESTED')
          fail('INVALID_TRANSITION', 'Yêu cầu hoàn không ở trạng thái chờ.');
        const updated = await one(
          tx,
          "UPDATE refunds SET status='SUCCEEDED',provider_reference=$2,succeeded_at=clock_timestamp() WHERE id=$1 RETURNING *",
          [refundId, `sandbox-${refundId}`],
        );
        await audit(tx, actor.id, 'refund.sandbox_confirm', 'refund', refundId, requestId);
        return updated;
      });
    });
  }
}
