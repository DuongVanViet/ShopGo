ALTER TABLE orders ADD COLUMN arrived_at timestamptz,
 ADD COLUMN checkout_total bigint CHECK(checkout_total>=0),
 ADD COLUMN checkout_discount bigint CHECK(checkout_discount>=0);
CREATE INDEX ready_arrivals ON orders(store_id,arrived_at,id) WHERE status='READY' AND arrived_at IS NOT NULL;
-- Keep the original payment agreement for settlement and late payment callbacks.
ALTER TABLE orders DROP CONSTRAINT order_payment_terms;
ALTER TABLE orders ADD CONSTRAINT order_payment_terms CHECK (
 deposit_percent BETWEEN 0 AND 100 AND deposit_amount>=0 AND amount_due_now>=0 AND remaining_amount>=0
 AND amount_due_now+remaining_amount=COALESCE(checkout_total,total)
 AND ((payment_plan='FULL_ONLINE' AND payment_method='ONLINE' AND deposit_percent=0 AND deposit_amount=0 AND remaining_amount=0)
 OR (payment_plan='DEPOSIT_15' AND payment_method='PAY_AT_PICKUP' AND deposit_percent=15 AND deposit_amount=amount_due_now
     AND deposit_amount=(COALESCE(checkout_total,total)*15+99)/100)
 OR (payment_plan='LEGACY_PAY_AT_PICKUP' AND payment_method='PAY_AT_PICKUP' AND deposit_percent=0 AND deposit_amount=0 AND amount_due_now=0)));
ALTER TABLE order_items ADD COLUMN allow_substitution boolean NOT NULL DEFAULT false;
-- Separate lines can end up with the same SKU and different agreed prices after a replacement.
ALTER TABLE order_items DROP CONSTRAINT order_items_order_id_sku_id_key;
CREATE INDEX order_items_by_order ON order_items(order_id,sku_id);
CREATE TABLE order_substitutions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id),
 item_id uuid NOT NULL REFERENCES order_items(id), proposed_by uuid NOT NULL REFERENCES users(id),
 old_sku_id uuid NOT NULL REFERENCES skus(id), old_name text NOT NULL, old_quantity integer NOT NULL, old_amount bigint NOT NULL,
 sku_id uuid NOT NULL REFERENCES skus(id), name text NOT NULL, quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000),
 unit_price bigint NOT NULL CHECK(unit_price>=0), proposed_total bigint NOT NULL CHECK(proposed_total>=0), previous_total bigint NOT NULL,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','ACCEPTED','DECLINED','WITHDRAWN')),
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE UNIQUE INDEX one_pending_replacement ON order_substitutions(order_id) WHERE status='PENDING';
CREATE INDEX substitutions_by_order ON order_substitutions(order_id,created_at);
CREATE TABLE stock_alerts (
 user_id uuid NOT NULL REFERENCES users(id), store_id uuid NOT NULL, sku_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,store_id,sku_id),
 FOREIGN KEY(store_id,sku_id) REFERENCES store_skus(store_id,sku_id) ON DELETE CASCADE
);
CREATE INDEX stock_alerts_by_offer ON stock_alerts(store_id,sku_id);
CREATE INDEX notification_inbox ON notification_deliveries(user_id,created_at DESC,id DESC);
