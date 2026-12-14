CREATE TABLE password_recovery (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE,
  destination text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_delivery_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);

CREATE INDEX password_recovery_pending ON password_recovery(next_delivery_at) WHERE delivered_at IS NULL;

CREATE FUNCTION clear_password_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM password_recovery WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_password_recovery AFTER UPDATE OF password_hash, phone_normalized, email_normalized, status ON users
FOR EACH ROW WHEN (
  OLD.password_hash IS DISTINCT FROM NEW.password_hash OR OLD.phone_normalized IS DISTINCT FROM NEW.phone_normalized
  OR OLD.email_normalized IS DISTINCT FROM NEW.email_normalized OR OLD.status IS DISTINCT FROM NEW.status
) EXECUTE FUNCTION clear_password_recovery();
