ALTER TABLE goals ADD COLUMN created_seq BIGINT;

CREATE TABLE goal_monthly_reuses (
  goal_id TEXT PRIMARY KEY REFERENCES goals(id),
  source_id TEXT NOT NULL REFERENCES goals(id),
  series_id TEXT NOT NULL REFERENCES goals(id),
  target_month TEXT NOT NULL CHECK (target_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  node_count INTEGER NOT NULL CHECK (node_count > 0),
  UNIQUE (actor_id, request_id),
  UNIQUE (series_id, target_month)
);
