CREATE TABLE IF NOT EXISTS cart_lines (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  item_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS cart_lines_user_id_idx ON cart_lines (user_id);
