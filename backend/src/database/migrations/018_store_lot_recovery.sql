ALTER TABLE store_skus
  ADD COLUMN paused_by_parent boolean NOT NULL DEFAULT false,
  ADD COLUMN pricing_version integer NOT NULL DEFAULT 1;

-- Preserve outstanding quotes, including those issued before this migration.
UPDATE store_skus SET pricing_version=version;
CREATE FUNCTION set_offer_pricing_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.price,NEW.active,NEW.expires_on,NEW.sale_price,NEW.sale_starts_at,NEW.sale_ends_at)
     IS DISTINCT FROM
     (OLD.price,OLD.active,OLD.expires_on,OLD.sale_price,OLD.sale_starts_at,OLD.sale_ends_at) THEN
    NEW.pricing_version := OLD.pricing_version+1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER offer_pricing_version BEFORE UPDATE ON store_skus
  FOR EACH ROW EXECUTE FUNCTION set_offer_pricing_version();

-- Version 017 did not distinguish branch-wide suspension from an individual lot pause.
-- The last explicit price/status edit on a lot records the manager's own sale decision.
UPDATE store_skus l SET paused_by_parent=true
FROM store_skus parent
WHERE parent.store_id=l.store_id AND parent.sku_id=l.lot_parent_id AND NOT l.active
  AND (NOT parent.active OR EXISTS (
    SELECT 1 FROM audit_logs a WHERE a.entity_id=parent.sku_id AND a.details->>'storeId'=l.store_id::text
    AND ((a.action='catalog.product.update' AND a.details->'after'->>'active'='false')
      OR (a.action='catalog.price.update' AND a.details->>'active'='false'))))
  AND COALESCE((SELECT a.details->>'active' FROM audit_logs a
    WHERE a.action='catalog.price.update' AND a.entity_id=l.sku_id AND a.details->>'storeId'=l.store_id::text
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1),'true')='true';

UPDATE store_skus l SET active=true,paused_by_parent=false,version=l.version+1,updated_at=now()
FROM store_skus parent JOIN stores st ON st.id=parent.store_id
WHERE l.store_id=parent.store_id AND l.lot_parent_id=parent.sku_id AND parent.active
  AND l.paused_by_parent AND l.expires_on >= (now() AT TIME ZONE st.timezone)::date;

DROP TRIGGER withdraw_lots_after_product ON store_skus;
CREATE OR REPLACE FUNCTION withdraw_product_lots() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active THEN
    UPDATE store_skus l SET active=true,paused_by_parent=false,version=l.version+1,updated_at=now()
    FROM stores st WHERE st.id=NEW.store_id AND l.store_id=st.id AND l.lot_parent_id=NEW.sku_id
      AND l.paused_by_parent AND l.expires_on >= (now() AT TIME ZONE st.timezone)::date;
  ELSE
    UPDATE store_skus SET active=false,paused_by_parent=true,version=version+1,updated_at=now()
    WHERE store_id=NEW.store_id AND lot_parent_id=NEW.sku_id AND active;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sync_lots_after_product AFTER UPDATE OF active ON store_skus
  FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active AND NEW.lot_parent_id IS NULL)
  EXECUTE FUNCTION withdraw_product_lots();

-- One restock subscription per customer, store and product family.
INSERT INTO stock_alerts(user_id,store_id,sku_id,created_at)
SELECT a.user_id,a.store_id,ss.lot_parent_id,min(a.created_at)
FROM stock_alerts a JOIN store_skus ss USING(store_id,sku_id)
WHERE ss.lot_parent_id IS NOT NULL GROUP BY a.user_id,a.store_id,ss.lot_parent_id
ON CONFLICT(user_id,store_id,sku_id) DO UPDATE
SET created_at=least(stock_alerts.created_at,excluded.created_at);
DELETE FROM stock_alerts a USING store_skus ss
WHERE a.store_id=ss.store_id AND a.sku_id=ss.sku_id AND ss.lot_parent_id IS NOT NULL;

CREATE INDEX orders_store_time ON orders(store_id,created_at DESC,id DESC);
CREATE INDEX sellable_family_expiry ON store_skus(store_id,(coalesce(lot_parent_id,sku_id)),expires_on,sku_id) WHERE active;
