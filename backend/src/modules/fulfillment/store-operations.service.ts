import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor } from '../../common/context';
import { expected, storeAccess } from '../../common/access';
import { audit } from '../../common/events';
import { fail, must } from '../../common/errors';
import { idempotent } from '../../common/idempotency';
import { Db, one, rows, Tx } from '../../database/db';
import { paginate } from '../catalog/catalog.service';
import type { LotInput, ShelfInput } from './store-operations.controller';

const familySql = `SELECT ss.sku_id,ss.lot_parent_id,ss.lot_code,ss.price,ss.sale_price,ss.version,ss.shelf_zone,ss.shelf_aisle,ss.shelf_bin,s.name,
 to_char(ss.expires_on,'YYYY-MM-DD') AS expires_on,b.on_hand,b.reserved,b.on_hand-b.reserved AS available
 FROM store_skus ss JOIN skus s ON s.id=ss.sku_id JOIN inventory_balances b USING(store_id,sku_id)
 WHERE ss.store_id=$1 AND (ss.sku_id=$2 OR ss.lot_parent_id=$2) ORDER BY ss.expires_on NULLS LAST,ss.sku_id`;

@Injectable()
export class StoreOperations {
  constructor(@Inject(Db) private readonly db: Db) {}
  async queue(a: Actor, s: string, group: string, cursor?: string) {
    await storeAccess(this.db.pool, a, s, ['PICKER']);
    const items = await rows(
      this.db.pool,
      `WITH queue AS (
  SELECT o.id,o.code,o.status,o.total,o.version,f.starts_at,o.created_at,u.display_name AS picker_name,pa.picker_id,
   (SELECT sum(quantity)::int FROM order_items WHERE order_id=o.id) AS item_count,
   CASE WHEN o.status='CONFIRMED' THEN CASE WHEN f.starts_at<=now()+interval '60 minutes' THEN 'SOON' ELSE 'LATER' END ELSE o.status END AS bucket
  FROM orders o JOIN fulfillment_slots f ON f.id=o.slot_id LEFT JOIN picking_assignments pa ON pa.order_id=o.id AND pa.status='ACTIVE'
  LEFT JOIN users u ON u.id=pa.picker_id WHERE o.store_id=$1 AND o.status IN ('CONFIRMED','PICKING','READY')
  AND ($3 OR o.status='CONFIRMED' OR pa.picker_id=$2 OR EXISTS (SELECT 1 FROM store_memberships m WHERE m.store_id=$1 AND m.user_id=$2 AND m.role='MANAGER')))
  SELECT * FROM queue WHERE (CASE WHEN $4='ALL' THEN status<>'READY' ELSE bucket=$4 END)
  AND ($5::uuid IS NULL OR (starts_at,id)>(SELECT f.starts_at,o.id FROM orders o JOIN fulfillment_slots f ON f.id=o.slot_id WHERE o.store_id=$1 AND o.id=$5))
  ORDER BY starts_at,id LIMIT 41`,
      [s, a.id, a.is_admin, group, cursor ?? null],
    );
    return paginate(items, 40);
  }
  async stock(a: Actor, s: string, k: string) {
    await storeAccess(this.db.pool, a, s, ['MANAGER']);
    const offer = must(
      await one(
        this.db.pool,
        'SELECT coalesce(lot_parent_id,sku_id) AS root FROM store_skus WHERE store_id=$1 AND sku_id=$2',
        [s, k],
      ),
    );
    return { rootId: offer.root, items: await rows(this.db.pool, familySql, [s, offer.root]) };
  }
  shelf(a: Actor, s: string, k: string, input: ShelfInput) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['MANAGER']);
      const target = must(
        await one(tx, 'SELECT * FROM store_skus WHERE store_id=$1 AND sku_id=$2 FOR UPDATE', [
          s,
          k,
        ]),
      );
      expected(target, input.expectedVersion);
      await tx.query(
        'UPDATE store_skus SET shelf_zone=$3,shelf_aisle=$4,shelf_bin=$5,version=version+1 WHERE store_id=$1 AND sku_id=$2',
        [s, k, input.zone, input.aisle, input.bin],
      );
      return { saved: true };
    });
  }
  receive(a: Actor, s: string, k: string, input: LotInput, key?: string) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['MANAGER']);
      return idempotent(tx, a.id, 'lot.receive:' + s + ':' + k, key, input, async () => {
        const root = must(
          await one(
            tx,
            `SELECT ss.*,p.product_id,p.name,p.unit,(now() AT TIME ZONE st.timezone)::date <= $3::date AS valid,
   (($3::date+1)::timestamp AT TIME ZONE st.timezone) AS ends_at FROM store_skus ss JOIN skus p ON p.id=ss.sku_id JOIN stores st ON st.id=ss.store_id
   WHERE ss.store_id=$1 AND ss.sku_id=$2 AND ss.lot_parent_id IS NULL AND ss.active AND p.active FOR UPDATE OF ss`,
            [s, k, input.expiresOn],
          ),
        );
        if (!root.valid) fail('LOT_EXPIRED', 'Ngày hết hạn của lô đã qua.', 422);
        if (input.salePrice !== null && input.salePrice >= root.price)
          fail('INVALID_DISCOUNT', 'Giá giảm phải thấp hơn giá gốc.', 422);
        if (
          await one(
            tx,
            'SELECT 1 FROM store_skus WHERE store_id=$1 AND lot_parent_id=$2 AND lower(lot_code)=lower($3)',
            [s, k, input.code],
          )
        )
          fail('LOT_EXISTS', 'Mã lô đã tồn tại cho sản phẩm này.');
        const sku = randomUUID();
        if (input.source === 'ON_HAND') {
          if (
            !(await one(
              tx,
              'UPDATE inventory_balances SET on_hand=on_hand-$3,version=version+1,updated_at=now() WHERE store_id=$1 AND sku_id=$2 AND on_hand-reserved>=$3 RETURNING sku_id',
              [s, k, input.quantity],
            ))
          )
            fail('INSUFFICIENT_STOCK', 'Chỉ có thể tách phần tồn chưa giữ cho đơn.');
          await tx.query(
            "INSERT INTO stock_movements(store_id,sku_id,delta_on_hand,delta_reserved,reason,reference_id,actor_id) VALUES($1,$2,-$3::bigint,0,'ADJUSTMENT',$4,$5)",
            [s, k, input.quantity, sku, a.id],
          );
        }
        await tx.query('INSERT INTO skus(id,product_id,code,name,unit) VALUES($1,$2,$3,$4,$5)', [
          sku,
          root.product_id,
          'LOT-' + sku,
          root.name + ' · Lô ' + input.code,
          root.unit,
        ]);
        await tx.query(
          `INSERT INTO store_skus(store_id,sku_id,lot_parent_id,lot_code,price,expires_on,sale_price,sale_starts_at,sale_ends_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::bigint IS NULL THEN NULL ELSE now() END,$8)`,
          [
            s,
            sku,
            k,
            input.code,
            root.price,
            input.expiresOn,
            input.salePrice,
            input.salePrice === null ? null : root.ends_at,
          ],
        );
        await tx.query('INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,$3)', [
          s,
          sku,
          input.quantity,
        ]);
        await tx.query(
          "INSERT INTO stock_movements(store_id,sku_id,delta_on_hand,delta_reserved,reason,reference_id,actor_id) VALUES($1,$2,$3,0,'RECEIPT',$4,$5)",
          [s, sku, input.quantity, sku, a.id],
        );
        await audit(tx, a.id, 'lot.receive', 'sku', sku, key!, {
          storeId: s,
          parentSkuId: k,
          ...input,
        });
        return { skuId: sku };
      });
    });
  }
  lotPrice(a: Actor, s: string, k: string, price: number | null, v: number) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['MANAGER']);
      const offer = must(
        await one(
          tx,
          `SELECT ss.*,((ss.expires_on+1)::timestamp AT TIME ZONE st.timezone) AS ends_at
   FROM store_skus ss JOIN stores st ON st.id=ss.store_id WHERE ss.store_id=$1 AND ss.sku_id=$2 AND ss.lot_parent_id IS NOT NULL FOR UPDATE OF ss`,
          [s, k],
        ),
      );
      expected(offer, v);
      if (
        price !== null &&
        (price >= offer.price || new Date(offer.ends_at).getTime() <= Date.now())
      )
        fail('INVALID_DISCOUNT', 'Kiểm tra giá giảm và hạn sử dụng của lô.', 422);
      await tx.query(
        'UPDATE store_skus SET sale_price=$3,sale_starts_at=CASE WHEN $3::bigint IS NULL THEN NULL ELSE now() END,sale_ends_at=$4,version=version+1 WHERE store_id=$1 AND sku_id=$2',
        [s, k, price, price === null ? null : offer.ends_at],
      );
      return { saved: true };
    });
  }
  async issues(a: Actor, s: string, status: string, cursor?: string) {
    await storeAccess(this.db.pool, a, s, ['MANAGER']);
    const result = await rows(
      this.db.pool,
      `SELECT i.id,i.created_at,i.category,i.note,i.counted,i.observed,i.quantity,i.photo IS NOT NULL AS has_photo,
   i.review_status,o.code,u.display_name AS reporter,sku.name,b.on_hand,b.reserved,b.version
  FROM order_issues i JOIN orders o ON o.id=i.order_id JOIN users u ON u.id=i.actor_id JOIN order_items line ON line.id=i.item_id
  JOIN skus sku ON sku.id=coalesce(i.sku_id,line.sku_id) JOIN inventory_balances b ON b.store_id=o.store_id AND b.sku_id=sku.id
  WHERE o.store_id=$1 AND i.review_status=$2 AND ($3::uuid IS NULL OR (i.created_at,i.id)<(SELECT created_at,id FROM order_issues WHERE id=$3))
  ORDER BY i.created_at DESC,i.id DESC LIMIT 31`,
      [s, status, cursor ?? null],
    );
    return paginate(result, 30);
  }
  async photo(a: Actor, s: string, i: string) {
    await storeAccess(this.db.pool, a, s, ['MANAGER']);
    return must(
      await one(
        this.db.pool,
        'SELECT photo FROM order_issues i JOIN orders o ON o.id=i.order_id WHERE i.id=$1 AND o.store_id=$2 AND photo IS NOT NULL',
        [i, s],
      ),
    );
  }
  review(
    a: Actor,
    s: string,
    i: string,
    input: { decision: 'APPROVED' | 'DISMISSED'; expectedVersion: number; recount?: number },
  ) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['MANAGER']);
      const issue = must(
        await one(
          tx,
          'SELECT i.*,coalesce(i.sku_id,line.sku_id) AS target FROM order_issues i JOIN orders o ON o.id=i.order_id JOIN order_items line ON line.id=i.item_id WHERE i.id=$1 AND o.store_id=$2 FOR UPDATE OF i',
          [i, s],
        ),
      );
      if (issue.review_status === input.decision) return { status: input.decision };
      if (issue.review_status !== 'PENDING') fail('ALREADY_REVIEWED', 'Báo cáo đã được xử lý.');
      if (input.decision === 'APPROVED') {
        const balance = must(
          await one(
            tx,
            'SELECT * FROM inventory_balances WHERE store_id=$1 AND sku_id=$2 FOR UPDATE',
            [s, issue.target],
          ),
        );
        expected(balance, input.expectedVersion);
        if (
          input.recount === undefined &&
          (issue.counted === null || issue.observed !== balance.on_hand)
        )
          fail('RECOUNT_REQUIRED', 'Tồn đã thay đổi. Hãy kiểm đếm lại trước khi duyệt.');
        const quantity = input.recount ?? issue.counted;
        if (quantity < balance.reserved)
          fail(
            'STOCK_RESERVED',
            'Số còn tốt thấp hơn lượng đang giữ. Hãy xử lý các đơn bị ảnh hưởng trước.',
          );
        await tx.query(
          'UPDATE inventory_balances SET on_hand=$3,version=version+1,updated_at=now() WHERE store_id=$1 AND sku_id=$2',
          [s, issue.target, quantity],
        );
        await tx.query(
          "INSERT INTO stock_movements(store_id,sku_id,delta_on_hand,delta_reserved,reason,reference_id,actor_id) VALUES($1,$2,$3,0,'ADJUSTMENT',$4,$5)",
          [s, issue.target, quantity - balance.on_hand, i, a.id],
        );
      }
      await tx.query(
        'UPDATE order_issues SET review_status=$2,reviewed_by=$3,reviewed_at=now() WHERE id=$1',
        [i, input.decision, a.id],
      );
      await audit(tx, a.id, 'inventory.review', 'issue', i, i, { ...input, storeId: s });
      return { status: input.decision };
    });
  }
  private async shiftView(tx: Tx, s: string) {
    const latest = await one(
      tx,
      `SELECT h.id,h.closed_at,h.note,h.summary,u.display_name AS closed_by FROM store_shift_handovers h JOIN users u ON u.id=h.closed_by WHERE h.store_id=$1 ORDER BY h.closed_at DESC,h.id DESC LIMIT 1`,
      [s],
    );
    const interval = must(
      await one(
        tx,
        `SELECT COALESCE($2::timestamptz,shift_tracking_from) AS opened_at, shift_tracking_from,now() AS closed_at FROM stores WHERE id=$1`,
        [s, latest?.closed_at ?? null],
      ),
    );
    const orders = await rows(
      tx,
      `SELECT o.id,o.code,o.status,o.arrived_at,f.starts_at,u.display_name AS picker_name,
   EXISTS(SELECT 1 FROM order_substitutions p WHERE p.order_id=o.id AND p.status='PENDING') AS waiting_reply,
   COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',kind,'quantity',quantity,'location',location) ORDER BY position) FROM pickup_bags WHERE order_id=o.id),'[]') AS bags
   FROM orders o JOIN fulfillment_slots f ON f.id=o.slot_id LEFT JOIN picking_assignments pa ON pa.order_id=o.id AND pa.status='ACTIVE' LEFT JOIN users u ON u.id=pa.picker_id
   WHERE o.store_id=$1 AND o.status IN ('CONFIRMED','PICKING','READY') ORDER BY f.starts_at,o.id`,
      [s],
    );
    const cash = await rows(
      tx,
      `SELECT c.shift_reference,count(*)::int AS collections,sum(c.amount)::bigint AS amount FROM counter_collections c JOIN orders o ON o.id=c.order_id
   WHERE o.store_id=$1 AND c.closed_shift_id IS NULL AND c.collected_at >= $2 AND c.collected_at < $3 GROUP BY c.shift_reference ORDER BY c.shift_reference`,
      [s, interval.shift_tracking_from, interval.closed_at],
    );
    return { latest, openedAt: interval.opened_at, closedAt: interval.closed_at, orders, cash };
  }
  shift(a: Actor, s: string) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['COUNTER']);
      return this.shiftView(tx, s);
    });
  }
  close(a: Actor, s: string, input: { previousId: string | null; note: string }, key?: string) {
    return this.db.tx(async (tx) => {
      await storeAccess(tx, a, s, ['COUNTER']);
      return idempotent(tx, a.id, 'shift.close:' + s, key, input, async () => {
        await tx.query('SELECT id FROM stores WHERE id=$1 FOR UPDATE', [s]);
        const view = await this.shiftView(tx, s);
        if ((view.latest?.id ?? null) !== input.previousId)
          fail('SHIFT_CHANGED', 'Một nhân viên đã chốt ca. Vui lòng tải lại.');
        const handover = must(
          await one(
            tx,
            'INSERT INTO store_shift_handovers(store_id,closed_by,opened_at,closed_at,note,summary) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
            [
              s,
              a.id,
              view.openedAt,
              view.closedAt,
              input.note,
              JSON.stringify({ orders: view.orders, cash: view.cash }),
            ],
          ),
        );
        await tx.query(
          'UPDATE counter_collections c SET closed_shift_id=$2 FROM orders o JOIN stores st ON st.id=o.store_id WHERE o.id=c.order_id AND st.id=$1 AND c.closed_shift_id IS NULL AND c.collected_at>=st.shift_tracking_from AND c.collected_at<$3',
          [s, handover.id, view.closedAt],
        );
        return handover;
      });
    });
  }
}
