ALTER TABLE payment_attempts
  ADD COLUMN gateway_environment text,
  ADD COLUMN gateway_app_id text,
  ADD COLUMN checkout_url text,
  ADD COLUMN gateway_transaction_id text,
  ADD COLUMN next_query_at timestamptz;

CREATE UNIQUE INDEX payment_gateway_transaction ON payment_attempts
  (provider,gateway_environment,gateway_app_id,gateway_transaction_id)
  WHERE gateway_transaction_id IS NOT NULL;
CREATE INDEX zalopay_queries_due ON payment_attempts(next_query_at)
  WHERE provider='zalopay' AND status IN ('INITIATED','PENDING');
