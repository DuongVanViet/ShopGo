import { rows, Tx } from '../../database/db';
import { storePriceFields } from './store-price';

export const sellableOffers = `SELECT ss.store_id,coalesce(ss.lot_parent_id,ss.sku_id) AS root_id,
  ss.sku_id,s.name,to_char(ss.expires_on,'YYYY-MM-DD') AS expires_on,${storePriceFields},b.on_hand-b.reserved AS available
  FROM store_skus ss JOIN skus s ON s.id=ss.sku_id JOIN stores st ON st.id=ss.store_id
  JOIN inventory_balances b USING(store_id,sku_id)
  WHERE st.status='ACTIVE' AND ss.active AND s.active AND b.on_hand>b.reserved
  AND (ss.expires_on IS NULL OR ss.expires_on >= (statement_timestamp() AT TIME ZONE st.timezone)::date)`;

interface FamilyOffer {
  root_id: string;
  sku_id: string;
  name: string;
  expires_on: string | null;
  price: number;
  in_cart: number;
  can_add: number;
}

export function familyOffers(tx: Tx, storeId: string, roots: string[], cartId: string) {
  return rows<FamilyOffer>(
    tx,
    `SELECT f.*,coalesce(ci.quantity,0) AS in_cart,
    greatest(0,least(f.available,1000)-coalesce(ci.quantity,0)) AS can_add
    FROM (${sellableOffers}) f LEFT JOIN cart_items ci ON ci.cart_id=$3 AND ci.sku_id=f.sku_id
    WHERE f.store_id=$1 AND f.root_id=ANY($2::uuid[])
    ORDER BY f.root_id,f.expires_on NULLS LAST,f.sku_id`,
    [storeId, roots, cartId],
  );
}

export function allocateByExpiry(offers: FamilyOffer[], quantity: number) {
  let remaining = quantity;
  const items = [];
  for (const offer of offers) {
    const take = Math.min(remaining, offer.can_add);
    if (take <= 0) continue;
    items.push({
      skuId: offer.sku_id,
      name: offer.name,
      expiresOn: offer.expires_on,
      quantity: take,
      price: offer.price,
      inCart: offer.in_cart,
    });
    remaining -= take;
    if (!remaining) break;
  }
  return { items, remaining };
}
