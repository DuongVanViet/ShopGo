CREATE TABLE auth_email_challenges (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('REGISTER', 'LOGIN')),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email', 'local')),
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_delivery_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE (email, purpose),
  CHECK ((purpose = 'LOGIN') = (user_id IS NOT NULL))
);

CREATE INDEX auth_email_challenges_pending ON auth_email_challenges(next_delivery_at)
  WHERE delivered_at IS NULL;
CREATE INDEX auth_email_challenges_user ON auth_email_challenges(user_id) WHERE user_id IS NOT NULL;

CREATE FUNCTION clear_auth_email_challenges() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM auth_email_challenges WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_auth_email_challenges AFTER UPDATE OF email_normalized, status, password_hash ON users
FOR EACH ROW WHEN (
  OLD.email_normalized IS DISTINCT FROM NEW.email_normalized OR OLD.status IS DISTINCT FROM NEW.status
  OR OLD.password_hash IS DISTINCT FROM NEW.password_hash
) EXECUTE FUNCTION clear_auth_email_challenges();
