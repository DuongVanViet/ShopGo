ALTER TABLE store_skus ADD COLUMN shelf_zone text, ADD COLUMN shelf_aisle text, ADD COLUMN shelf_bin text,
  ADD COLUMN lot_parent_id uuid, ADD COLUMN lot_code text,
  ADD FOREIGN KEY (store_id,lot_parent_id) REFERENCES store_skus(store_id,sku_id),
  ADD CHECK ((lot_parent_id IS NULL AND lot_code IS NULL) OR (lot_parent_id IS NOT NULL AND lot_code IS NOT NULL AND lot_parent_id<>sku_id AND expires_on IS NOT NULL));
CREATE UNIQUE INDEX store_batch_number ON store_skus(store_id,lot_parent_id,lower(lot_code)) WHERE lot_parent_id IS NOT NULL;
CREATE INDEX batch_expiry ON store_skus(store_id,lot_parent_id,expires_on);
-- Withdrawing a product from a branch also withdraws its batches there.
CREATE FUNCTION withdraw_product_lots() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE store_skus SET active=false,version=version+1,updated_at=now()
 WHERE store_id=NEW.store_id AND lot_parent_id=NEW.sku_id AND active;
 RETURN NEW;
END $$;
CREATE TRIGGER withdraw_lots_after_product AFTER UPDATE OF active ON store_skus
 FOR EACH ROW WHEN (OLD.active AND NOT NEW.active AND NEW.lot_parent_id IS NULL)
 EXECUTE FUNCTION withdraw_product_lots();
CREATE TABLE pickup_bags (
 order_id uuid NOT NULL REFERENCES orders(id), position integer NOT NULL,
 kind text NOT NULL CHECK(kind IN ('AMBIENT','CHILLED','FROZEN')), quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 999),
 location text NOT NULL CHECK(length(location) BETWEEN 1 AND 100), PRIMARY KEY(order_id,position)
);
ALTER TABLE order_issues ADD COLUMN sku_id uuid REFERENCES skus(id), ADD COLUMN counted integer CHECK(counted>=0),
 ADD COLUMN observed bigint, ADD COLUMN photo text, ADD COLUMN review_status text NOT NULL DEFAULT 'PENDING' CHECK(review_status IN ('PENDING','APPROVED','DISMISSED')),
 ADD COLUMN reviewed_by uuid REFERENCES users(id), ADD COLUMN reviewed_at timestamptz;
CREATE INDEX pending_order_issues ON order_issues(order_id,created_at) WHERE review_status='PENDING';
CREATE TABLE store_shift_handovers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid NOT NULL REFERENCES stores(id), closed_by uuid NOT NULL REFERENCES users(id),
 opened_at timestamptz NOT NULL, closed_at timestamptz NOT NULL, note text NOT NULL, summary jsonb NOT NULL
);
CREATE INDEX shift_handovers_latest ON store_shift_handovers(store_id,closed_at DESC,id DESC);
ALTER TABLE stores ADD COLUMN shift_tracking_from timestamptz NOT NULL DEFAULT now();
UPDATE stores SET shift_tracking_from=date_trunc('day',now() AT TIME ZONE timezone) AT TIME ZONE timezone;
ALTER TABLE counter_collections ADD COLUMN closed_shift_id uuid REFERENCES store_shift_handovers(id);
CREATE INDEX unclosed_counter_cash ON counter_collections(collected_at) WHERE closed_shift_id IS NULL;
