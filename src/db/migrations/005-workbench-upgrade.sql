-- 面向 30~120 人组织的目标对齐、双轨信心阻塞披露、协作贡献确认与受控周期成果快照升级。
ALTER TABLE goals ADD COLUMN IF NOT EXISTS align_mode TEXT NOT NULL DEFAULT 'rollup' CHECK (align_mode IN ('rollup', 'driver'));
ALTER TABLE goals ADD COLUMN IF NOT EXISTS guardrail TEXT NOT NULL DEFAULT '';
ALTER TABLE goals ADD COLUMN IF NOT EXISTS challenge_level TEXT NOT NULL DEFAULT 'committed' CHECK (challenge_level IN ('committed', 'stretch'));

ALTER TABLE checkins ADD COLUMN IF NOT EXISTS confidence TEXT CHECK (confidence IN ('high', 'medium', 'low'));
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS blocker TEXT NOT NULL DEFAULT '';
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS ask_uid INTEGER;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('mention', 'reply', 'reaction', 'help_request', 'recognition'));

CREATE TABLE IF NOT EXISTS checkin_recognitions (
  checkin_id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  author_id INTEGER NOT NULL,
  recognized_by INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS checkin_recognitions_author ON checkin_recognitions(author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS checkin_recognitions_goal ON checkin_recognitions(goal_id);

CREATE TABLE IF NOT EXISTS period_reviews (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  period TEXT NOT NULL,
  self_breakthrough TEXT NOT NULL DEFAULT '',
  self_collaboration TEXT NOT NULL DEFAULT '',
  self_next TEXT NOT NULL DEFAULT '',
  self_submitted_at TIMESTAMPTZ,
  reviewer_id INTEGER,
  calibration_tier TEXT NOT NULL DEFAULT '' CHECK (calibration_tier IN ('', 'exceeds', 'meets', 'developing')),
  reviewer_comment TEXT NOT NULL DEFAULT '',
  calibrated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (user_id, period)
);
CREATE INDEX IF NOT EXISTS period_reviews_period ON period_reviews(period, user_id);
