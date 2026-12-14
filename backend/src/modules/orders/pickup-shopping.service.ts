import { Injectable, Inject } from '@nestjs/common';
import { Db, one, rows, Tx } from '../../database/db';
import { customerAccess, expected, ownOrder, storeAccess } from '../../common/access';
import { Actor } from '../../common/context';
import { fail } from '../../common/errors';
import { idempotent } from '../../common/idempotency';
import { CartService } from '../cart/cart.service';
import { allocateByExpiry, familyOffers } from '../catalog/lot-stock';
import { state } from './order-domain';

export interface ReorderSelection {
  skuId: string;
  quantity: number;
  price: number;
}

@Injectable()
export class PickupShoppingService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CartService) private readonly carts: CartService,
  ) {}

  arrive(actor: Actor, orderId: string) {
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      const order = await ownOrder(tx, actor, orderId, true);
      state(order, ['READY']);
      if (order.arrived_at) return { arrivedAt: order.arrived_at };
      return one(
        tx,
        'UPDATE orders SET arrived_at=clock_timestamp() WHERE id=$1 RETURNING arrived_at',
        [orderId],
      );
    });
  }

  async queue(actor: Actor, storeId: string) {
    await storeAccess(this.db.pool, actor, storeId, ['COUNTER']);
    return rows(
      this.db.pool,
      `SELECT id,code,arrived_at,COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',kind,'quantity',quantity,'location',location) ORDER BY position) FROM pickup_bags WHERE order_id=orders.id),'[]') AS bags, floor(extract(epoch FROM (statement_timestamp()-arrived_at))/60)::int AS wait_minutes
    FROM orders WHERE store_id=$1 AND status='READY' AND arrived_at IS NOT NULL ORDER BY arrived_at,id`,
      [storeId],
    );
  }

  private async preview(tx: Tx, actor: Actor, orderId: string) {
    await customerAccess(tx, actor);
    const order = await ownOrder(tx, actor, orderId);
    state(order, ['COMPLETED']);
    const cart = await this.carts.active(tx, actor, order.store_id);
    const purchased = await rows(
      tx,
      `WITH purchased AS (
        SELECT coalesce(ss.lot_parent_id,i.sku_id) AS family_id,sum(i.quantity)::int AS old_quantity,
          sum(i.line_total)::bigint AS old_amount
        FROM order_items i LEFT JOIN store_skus ss ON ss.store_id=$2 AND ss.sku_id=i.sku_id
        WHERE i.order_id=$1 GROUP BY coalesce(ss.lot_parent_id,i.sku_id))
      SELECT p.*,s.name AS family_name,ss.price,
        CASE WHEN ss.sku_id IS NULL OR NOT s.active OR NOT ss.active THEN 'DISCONTINUED'
             WHEN ss.expires_on < (statement_timestamp() AT TIME ZONE st.timezone)::date THEN 'EXPIRED'
             ELSE 'OUT_OF_STOCK' END AS unavailable_reason
      FROM purchased p JOIN skus s ON s.id=p.family_id JOIN stores st ON st.id=$2
      LEFT JOIN store_skus ss ON ss.store_id=st.id AND ss.sku_id=s.id ORDER BY s.name,s.id`,
      [orderId, order.store_id],
    );
    const available = await familyOffers(
      tx,
      order.store_id,
      purchased.map((p) => p.family_id),
      cart.id,
    );
    const families = new Map<string, typeof available>();
    for (const offer of available) {
      const group = families.get(offer.root_id);
      if (group) group.push(offer);
      else families.set(offer.root_id, [offer]);
    }
    const items = purchased.flatMap((p) => {
      const stock = families.get(p.family_id) ?? [];
      const plan = allocateByExpiry(stock, p.old_quantity);
      const summary = {
        family_id: p.family_id,
        family_name: p.family_name,
        old_quantity: p.old_quantity,
        old_amount: p.old_amount,
        missing_quantity: plan.remaining,
      };
      if (!plan.items.length)
        return [
          {
            ...summary,
            sku_id: p.family_id,
            name: p.family_name,
            price: p.price,
            expires_on: null,
            can_add: 0,
            in_cart: stock.reduce((sum, row) => sum + row.in_cart, 0),
            unavailable_reason: stock.length ? 'IN_CART' : p.unavailable_reason,
          },
        ];
      return plan.items.map((lot) => ({
        ...summary,
        sku_id: lot.skuId,
        name: lot.name,
        price: lot.price,
        expires_on: lot.expiresOn,
        can_add: lot.quantity,
        in_cart: lot.inCart,
        unavailable_reason: null,
      }));
    });
    return { cartId: cart.id, cartVersion: cart.version, storeId: order.store_id, items };
  }

  reorderPreview(actor: Actor, orderId: string) {
    return this.db.tx((tx) => this.preview(tx, actor, orderId));
  }

  reorder(
    actor: Actor,
    orderId: string,
    input: { cartId: string; cartVersion: number; items: ReorderSelection[] },
    key?: string,
  ) {
    return this.db.tx((tx) =>
      idempotent(tx, actor.id, `reorder:${orderId}`, key, input, async () => {
        const preview = await this.preview(tx, actor, orderId);
        if (preview.cartId !== input.cartId)
          fail('CART_CHANGED', 'Giỏ hàng đã đổi. Vui lòng xem lại.');
        expected({ version: preview.cartVersion }, input.cartVersion);
        const offers = new Map(preview.items.map((item) => [item.sku_id, item]));
        for (const selected of input.items) {
          const offer = offers.get(selected.skuId);
          if (
            !offer ||
            offer.price !== selected.price ||
            selected.quantity > Math.min(offer.can_add, offer.old_quantity)
          )
            fail('REORDER_CHANGED', 'Giá hoặc số lượng đã thay đổi. Vui lòng xem lại lựa chọn.');
          offers.delete(selected.skuId);
          await tx.query(
            `INSERT INTO cart_items(cart_id,sku_id,quantity) VALUES($1,$2,$3)
      ON CONFLICT(cart_id,sku_id) DO UPDATE SET quantity=cart_items.quantity+excluded.quantity`,
            [preview.cartId, selected.skuId, selected.quantity],
          );
        }
        await tx.query('UPDATE carts SET version=version+1,updated_at=now() WHERE id=$1', [
          preview.cartId,
        ]);
        return { storeId: preview.storeId };
      }),
    );
  }
}
