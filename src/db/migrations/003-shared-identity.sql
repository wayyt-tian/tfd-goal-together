ALTER TABLE users ADD COLUMN workbench_role TEXT NOT NULL DEFAULT '' CHECK(workbench_role IN ('','manager','sales','marketing','ops'));
ALTER TABLE users ADD COLUMN workbench_available BOOLEAN NOT NULL DEFAULT true;
CREATE TABLE chuanglang_codes (
  code_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  expires BIGINT NOT NULL
);
CREATE TABLE chuanglang_tokens (
  token_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE
);
CREATE INDEX chuanglang_codes_expiry ON chuanglang_codes(expires);
CREATE INDEX chuanglang_tokens_session ON chuanglang_tokens(session_hash);
