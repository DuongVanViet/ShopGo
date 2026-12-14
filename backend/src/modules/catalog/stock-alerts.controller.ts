import { Controller, Delete, Get, Inject, Param, Put } from '@nestjs/common';
import { Actor, CurrentActor } from '../../common/context';
import { id } from '../../common/validation';
import { Db, one, Tx } from '../../database/db';
import { sellableOffers } from './lot-stock';
import { customerAccess } from '../../common/access';
import { fail, must } from '../../common/errors';

@Controller('stores/:storeId/products/:skuId/stock-alert')
export class StockAlertsController {
  constructor(@Inject(Db) private readonly db: Db) {}
  private async offer(tx: Tx, store: string, sku: string) {
    return must(
      await one(
        tx,
        `SELECT coalesce(ss.lot_parent_id,ss.sku_id) AS root_id,
      (SELECT f.sku_id FROM (${sellableOffers}) f
       WHERE f.store_id=ss.store_id AND f.root_id=coalesce(ss.lot_parent_id,ss.sku_id)
       ORDER BY f.expires_on NULLS LAST,f.sku_id LIMIT 1) AS available_sku_id,
      (st.status='ACTIVE' AND s.active AND ss.active AND
        (ss.expires_on IS NULL OR ss.expires_on >= (statement_timestamp() AT TIME ZONE st.timezone)::date)) AS listed
      FROM store_skus ss JOIN stores st ON st.id=ss.store_id JOIN skus s ON s.id=ss.sku_id
      WHERE ss.store_id=$1 AND ss.sku_id=$2`,
        [id(store), id(sku)],
      ),
    );
  }
  @Get() status(
    @CurrentActor() actor: Actor,
    @Param('storeId') store: string,
    @Param('skuId') sku: string,
  ) {
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      const offer = await this.offer(tx, store, sku);
      return {
        availableSkuId: offer.available_sku_id,
        subscribed: !!(await one(
          tx,
          'SELECT 1 FROM stock_alerts WHERE user_id=$1 AND store_id=$2 AND sku_id=$3',
          [actor.id, store, offer.root_id],
        )),
      };
    });
  }
  @Put() subscribe(
    @CurrentActor() actor: Actor,
    @Param('storeId') store: string,
    @Param('skuId') sku: string,
  ) {
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      const offer = await this.offer(tx, store, sku);
      if (!offer.listed) fail('SKU_UNAVAILABLE', 'Sản phẩm đã ngừng bán hoặc hết hạn.', 404);
      if (offer.available_sku_id)
        fail('ALREADY_IN_STOCK', 'Sản phẩm đã có hàng. Bạn có thể thêm vào giỏ.');
      await tx.query(
        'INSERT INTO stock_alerts(user_id,store_id,sku_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [actor.id, store, offer.root_id],
      );
      return { subscribed: true };
    });
  }
  @Delete() remove(
    @CurrentActor() actor: Actor,
    @Param('storeId') store: string,
    @Param('skuId') sku: string,
  ) {
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      const offer = await this.offer(tx, store, sku);
      await tx.query('DELETE FROM stock_alerts WHERE user_id=$1 AND store_id=$2 AND sku_id=$3', [
        actor.id,
        store,
        offer.root_id,
      ]);
      return { subscribed: false };
    });
  }
}
