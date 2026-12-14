import { Inject, Injectable } from '@nestjs/common';
import { Actor } from '../../common/context';
import { customerAccess, expected, ownOrder, storeAccess } from '../../common/access';
import { fail, must } from '../../common/errors';
import { idempotent } from '../../common/idempotency';
import { Db, one, rows, Tx } from '../../database/db';
import { storePriceFields } from '../catalog/store-price';
import { paymentDetails, state } from './order-domain';

async function assignedOrder(tx: Tx, actor: Actor, storeId: string, orderId: string) {
  await storeAccess(tx, actor, storeId, ['PICKER']);
  const order = must(
    await one(tx, 'SELECT * FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [
      orderId,
      storeId,
    ]),
  );
  state(order, ['PICKING']);
  const allowed =
    actor.is_admin ||
    (await one(
      tx,
      `SELECT 1 FROM store_memberships m WHERE m.store_id=$1 AND m.user_id=$2 AND
 (m.role='MANAGER' OR (m.role='PICKER' AND EXISTS (SELECT 1 FROM picking_assignments WHERE order_id=$3 AND picker_id=$2 AND status='ACTIVE')))`,
      [storeId, actor.id, orderId],
    ));
  if (!allowed) fail('FORBIDDEN', 'Đơn đang được phân cho nhân viên khác.', 403);
  return order;
}

async function replacementOffer(tx: Tx, order: any, skuId: string, quantity: number) {
  const offer = await one(
    tx,
    `SELECT s.name,s.code,${storePriceFields}, b.on_hand-b.reserved AS available
 FROM store_skus ss JOIN stores st ON st.id=ss.store_id JOIN skus s ON s.id=ss.sku_id
 JOIN inventory_balances b USING(store_id,sku_id) JOIN fulfillment_slots f ON f.id=$3
 WHERE ss.store_id=$1 AND ss.sku_id=$2 AND s.active AND ss.active AND st.status='ACTIVE'
 AND (ss.expires_on IS NULL OR ss.expires_on >= (greatest(statement_timestamp(),f.ends_at-interval '1 microsecond') AT TIME ZONE st.timezone)::date)`,
    [order.store_id, skuId, order.slot_id],
  );
  if (!offer || offer.available < quantity)
    fail('REPLACEMENT_UNAVAILABLE', 'Món thay thế không còn đủ hàng hoặc đã hết hạn.');
  return offer!;
}

// Each reservation aggregates all lines for the same SKU. Movement records retain the individual swap.
async function swapReservation(tx: Tx, order: any, actor: Actor, p: any) {
  const prior = must(
    await one(
      tx,
      "SELECT * FROM inventory_reservations WHERE order_id=$1 AND sku_id=$2 AND status='COMMITTED' FOR UPDATE",
      [order.id, p.old_sku_id],
    ),
  );
  if (prior.quantity < p.old_quantity)
    fail('RESERVATION_MISSING', 'Số lượng giữ cho món cũ không đủ.');
  if (prior.quantity === p.old_quantity)
    await tx.query('DELETE FROM inventory_reservations WHERE id=$1', [prior.id]);
  else
    await tx.query('UPDATE inventory_reservations SET quantity=quantity-$2 WHERE id=$1', [
      prior.id,
      p.old_quantity,
    ]);
  await tx.query(
    'UPDATE inventory_balances SET reserved=reserved-$3,version=version+1,updated_at=now() WHERE store_id=$1 AND sku_id=$2',
    [order.store_id, p.old_sku_id, p.old_quantity],
  );
  const reserved = await one(
    tx,
    'UPDATE inventory_balances SET reserved=reserved+$3,version=version+1,updated_at=now() WHERE store_id=$1 AND sku_id=$2 AND on_hand-reserved >= $3 RETURNING sku_id',
    [order.store_id, p.sku_id, p.quantity],
  );
  if (!reserved) fail('REPLACEMENT_UNAVAILABLE', 'Món thay thế vừa hết hàng.');
  await tx.query(
    `INSERT INTO inventory_reservations(order_id,store_id,sku_id,quantity,status) VALUES($1,$2,$3,$4,'COMMITTED')
 ON CONFLICT(order_id,sku_id) DO UPDATE SET quantity=inventory_reservations.quantity+excluded.quantity`,
    [order.id, order.store_id, p.sku_id, p.quantity],
  );
  await tx.query(
    `INSERT INTO stock_movements(store_id,sku_id,delta_on_hand,delta_reserved,reason,reference_id,actor_id) VALUES
 ($1,$2,0,-$3::bigint,'RELEASE',$6,$7),($1,$4,0,$5,'RESERVE',$6,$7)`,
    [order.store_id, p.old_sku_id, p.old_quantity, p.sku_id, p.quantity, p.id, actor.id],
  );
}

async function refundExcess(tx: Tx, order: any, total: number) {
  const payment = await paymentDetails(tx, order);
  let excess = payment.onlineRetained - total;
  if (excess <= 0) return;
  const payments = await rows(
    tx,
    `SELECT p.id,p.amount-COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.payment_attempt_id=p.id AND r.status IN ('REQUESTED','PROCESSING','SUCCEEDED')),0)::bigint AS available
 FROM payment_attempts p WHERE p.order_id=$1 AND p.status='PAID' ORDER BY p.id FOR UPDATE`,
    [order.id],
  );
  for (const p of payments) {
    const amount = Math.min(excess, p.available);
    if (amount > 0)
      await tx.query(
        "INSERT INTO refunds(payment_attempt_id,amount,reason,status) VALUES($1,$2,'Chênh lệch thay sản phẩm','REQUESTED')",
        [p.id, amount],
      );
    excess -= amount;
    if (!excess) break;
  }
}

@Injectable()
export class SubstitutionService {
  constructor(@Inject(Db) private readonly db: Db) {}
  propose(
    actor: Actor,
    storeId: string,
    orderId: string,
    input: { itemId: string; skuId: string; quantity: number; expectedVersion: number },
    key?: string,
  ) {
    return this.db.tx((tx) =>
      idempotent(
        tx,
        actor.id,
        `substitution.propose:${storeId}:${orderId}`,
        key,
        input,
        async () => {
          const order = await assignedOrder(tx, actor, storeId, orderId);
          expected(order, input.expectedVersion);
          const item = must(
            await one(tx, 'SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [
              input.itemId,
              order.id,
            ]),
          );
          if (!item.allow_substitution || item.picked_quantity || item.sku_id === input.skuId)
            fail(
              'SUBSTITUTION_NOT_ALLOWED',
              'Chỉ được đề xuất món khác cho dòng chưa soạn mà khách cho phép.',
            );
          if (
            await one(
              tx,
              "SELECT id FROM order_substitutions WHERE order_id=$1 AND status='PENDING'",
              [order.id],
            )
          )
            fail('SUBSTITUTION_PENDING', 'Hãy xử lý đề xuất đang chờ trước.');
          const offer = await replacementOffer(tx, order, input.skuId, input.quantity);
          const subtotal = order.subtotal - item.line_total + offer.price * input.quantity;
          if (subtotal > 1_000_000_000_000) fail('CART_LIMIT', 'Tổng đơn vượt hạn mức.', 422);
          const total =
            subtotal - Math.min(subtotal, order.checkout_discount ?? order.discount) + order.fee;
          const proposal = await one(
            tx,
            `INSERT INTO order_substitutions(order_id,item_id,proposed_by,old_sku_id,old_name,old_quantity,old_amount,sku_id,name,quantity,unit_price,previous_total,proposed_total)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [
              order.id,
              item.id,
              actor.id,
              item.sku_id,
              item.name,
              item.quantity,
              item.line_total,
              input.skuId,
              offer.name,
              input.quantity,
              offer.price,
              order.total,
              total,
            ],
          );
          await tx.query('UPDATE orders SET version=version+1,updated_at=now() WHERE id=$1', [
            order.id,
          ]);
          await tx.query(
            "INSERT INTO outbox_events(aggregate_id,aggregate_version,type,payload) VALUES($1,$2,'order.substitution_proposed',$3)",
            [
              order.id,
              order.version + 1,
              JSON.stringify({
                type: 'order.substitution_proposed',
                userId: order.user_id,
                orderId: order.id,
              }),
            ],
          );
          return proposal;
        },
      ),
    );
  }
  decide(
    actor: Actor,
    orderId: string,
    proposalId: string,
    decision: 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN',
    storeId?: string,
  ) {
    return this.db.tx(async (tx) => {
      if (!storeId) await customerAccess(tx, actor);
      const order = storeId
        ? await assignedOrder(tx, actor, storeId, orderId)
        : await ownOrder(tx, actor, orderId, true);
      const proposal = must(
        await one(tx, 'SELECT * FROM order_substitutions WHERE order_id=$1 AND id=$2 FOR UPDATE', [
          orderId,
          proposalId,
        ]),
      );
      if (proposal.status === decision) return { status: decision };
      state(order, ['PICKING']);
      if (proposal.status !== 'PENDING') fail('PROPOSAL_CLOSED', 'Đề xuất đã được xử lý.');
      if (decision === 'ACCEPTED') {
        const offer = await replacementOffer(tx, order, proposal.sku_id, proposal.quantity);
        if (offer.price !== proposal.unit_price || offer.name !== proposal.name)
          fail(
            'OFFER_CHANGED',
            'Món thay thế đã thay đổi. Vui lòng từ chối để cửa hàng gửi đề xuất mới.',
          );
        const lineTotal = offer.price * proposal.quantity;
        const subtotal = order.subtotal - proposal.old_amount + lineTotal;
        const discount = Math.min(subtotal, order.checkout_discount ?? order.discount);
        const total = subtotal - discount + order.fee;
        if (total !== proposal.proposed_total || order.total !== proposal.previous_total)
          fail('ORDER_CHANGED', 'Tổng đơn đã thay đổi. Cần đề xuất mới.');
        await swapReservation(tx, order, actor, proposal);
        await tx.query(
          `UPDATE order_items SET sku_id=$2,name=$3,sku_code=$4,quantity=$5,unit_price=$6,original_unit_price=$7,line_total=$8,discount=0,picked_quantity=0 WHERE id=$1`,
          [
            proposal.item_id,
            proposal.sku_id,
            offer.name,
            offer.code,
            proposal.quantity,
            offer.price,
            offer.original_price,
            lineTotal,
          ],
        );
        await tx.query(
          `UPDATE orders SET checkout_total=COALESCE(checkout_total,total),checkout_discount=COALESCE(checkout_discount,discount),
      subtotal=$2,discount=$3,total=$4 WHERE id=$1`,
          [orderId, subtotal, discount, total],
        );
        await refundExcess(tx, order, total);
      }
      await tx.query('UPDATE order_substitutions SET status=$2,decided_at=now() WHERE id=$1', [
        proposal.id,
        decision,
      ]);
      await tx.query('UPDATE orders SET version=version+1,updated_at=now() WHERE id=$1', [
        order.id,
      ]);
      return { status: decision };
    });
  }
}
