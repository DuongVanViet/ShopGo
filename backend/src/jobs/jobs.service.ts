import { Inject, Injectable } from '@nestjs/common';
import { Db, one, rows } from '../database/db';
import { releaseOrder } from '../modules/orders/order-domain';
import { sellableOffers } from '../modules/catalog/lot-stock';
import { PasswordRecoveryService } from '../modules/auth/password-recovery.service';
import { EmailOtpService } from '../modules/auth/email-otp.service';

@Injectable()
export class JobsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PasswordRecoveryService) private readonly recovery: PasswordRecoveryService,
    @Inject(EmailOtpService) private readonly emailOtp: EmailOtpService,
  ) {}
  async expire() {
    return this.db.tx(async (tx) => {
      const orders = await rows(
        tx,
        "SELECT * FROM orders WHERE status='PENDING_PAYMENT' AND expires_at<=clock_timestamp() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED",
      );
      for (const order of orders)
        await releaseOrder(tx, order, 'EXPIRED', null, `expiry:${order.id}`, 'Hết hạn thanh toán');
      return orders.length;
    });
  }
  async dispatch() {
    const count = await this.db.tx(async (tx) => {
      await tx.query(`WITH due AS (
        SELECT id FROM shopping_reminders WHERE next_at<=now() ORDER BY next_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
      ), advanced AS (
        UPDATE shopping_reminders r SET next_at=now()+make_interval(days=>r.days) FROM due
        WHERE r.id=due.id RETURNING r.id,r.user_id,r.label
      ) INSERT INTO outbox_events(aggregate_id,aggregate_version,type,payload)
        SELECT id,1,'shopping.reminder',jsonb_build_object('type','shopping.reminder','userId',user_id,'title','Đến lịch mua '||label,
        'body','Bạn đã đặt lịch nhắc mua sản phẩm này. Mở Mầm để kiểm tra giá và hàng hiện có.') FROM advanced`);
      await tx.query(`WITH ready AS (
        SELECT a.user_id,a.store_id,a.sku_id,f.sku_id AS available_sku_id,f.name AS product_name,st.name AS store_name
        FROM stock_alerts a JOIN stores st ON st.id=a.store_id
        CROSS JOIN LATERAL (SELECT offer.sku_id,offer.name FROM (${sellableOffers}) offer
          WHERE offer.store_id=a.store_id AND offer.root_id=a.sku_id
          ORDER BY offer.expires_on NULLS LAST,offer.sku_id LIMIT 1) f
        ORDER BY a.created_at,a.user_id,a.store_id,a.sku_id LIMIT 100 FOR UPDATE OF a SKIP LOCKED
      ), sent AS (
        DELETE FROM stock_alerts a USING ready r WHERE (a.user_id,a.store_id,a.sku_id)=(r.user_id,r.store_id,r.sku_id)
        RETURNING r.*
      ) INSERT INTO outbox_events(aggregate_id,aggregate_version,type,payload)
        SELECT sku_id,1,'stock.available',jsonb_build_object('type','stock.available','userId',user_id,'storeId',store_id,
        'skuId',available_sku_id,'storeName',store_name,'name',product_name) FROM sent`);
      const events = await rows(
        tx,
        "SELECT * FROM outbox_events WHERE status='PENDING' AND available_at<=clock_timestamp() ORDER BY created_at,id LIMIT 100 FOR UPDATE SKIP LOCKED",
      );
      for (const event of events) {
        const receipt = await one(
          tx,
          "INSERT INTO consumer_receipts(consumer,event_id) VALUES('in-app-notifications',$1) ON CONFLICT DO NOTHING RETURNING event_id",
          [event.id],
        );
        if (
          receipt &&
          [
            'order.pending_payment',
            'order.confirmed',
            'order.picking',
            'order.ready',
            'order.cancelled',
            'order.expired',
            'order.completed',
            'stock.available',
            'shopping.reminder',
            'order.substitution_proposed',
          ].includes(event.type)
        ) {
          await tx.query(
            'INSERT INTO notification_deliveries(event_id,user_id,payload,created_at) VALUES($1,$2,$3,$4) ON CONFLICT(event_id) DO NOTHING',
            [
              event.id,
              event.payload.userId,
              JSON.stringify(
                ['stock.available', 'shopping.reminder', 'order.substitution_proposed'].includes(
                  event.type,
                )
                  ? event.payload
                  : { orderId: event.payload.orderId, status: event.payload.status },
              ),
              event.created_at,
            ],
          );
        }
        await tx.query(
          "UPDATE outbox_events SET status='PROCESSED',processed_at=clock_timestamp() WHERE id=$1",
          [event.id],
        );
      }
      return events.length;
    });
    await Promise.all([this.recovery.deliverPending(), this.emailOtp.deliverPending()]);
    return count;
  }
}
