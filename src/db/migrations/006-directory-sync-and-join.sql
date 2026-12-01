-- 006: 通讯录多级组织增量同步选项、团队统一入驻链接与无手机号成员入驻待审队列
ALTER TABLE directory_imports ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS team_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  code_hash TEXT NOT NULL,
  secret_box TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  max_failures INTEGER NOT NULL DEFAULT 20,
  failures INTEGER NOT NULL DEFAULT 0,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT,
  created_by INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_invites_active ON team_invites(created_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS join_requests (
  id TEXT PRIMARY KEY,
  invite_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  submitted_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by INTEGER,
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS join_requests_status ON join_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS join_requests_pending_user ON join_requests(user_id) WHERE status = 'pending';
