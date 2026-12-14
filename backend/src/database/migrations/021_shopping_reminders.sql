CREATE TABLE shopping_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label text NOT NULL,
  normalized text NOT NULL,
  days integer NOT NULL CHECK(days BETWEEN 1 AND 365),
  next_at timestamptz NOT NULL,
  UNIQUE(user_id,normalized)
);
CREATE INDEX shopping_reminders_due ON shopping_reminders(next_at,id);
