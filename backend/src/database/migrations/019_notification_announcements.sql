CREATE TABLE notification_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('promotion','release','news')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  author_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX announcements_latest ON notification_announcements(created_at DESC,id DESC);
CREATE TABLE notification_announcement_reads (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  announcement_id uuid NOT NULL REFERENCES notification_announcements(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(user_id,announcement_id)
);
