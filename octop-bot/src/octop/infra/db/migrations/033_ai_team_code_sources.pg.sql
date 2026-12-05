CREATE TABLE IF NOT EXISTS ai_team_code_sources (
  source_id TEXT PRIMARY KEY,
  user_group_id TEXT,
  project_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('git', 'local_dir', 'server_dir')),
  location TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT '',
  subdirectory TEXT NOT NULL DEFAULT '',
  auth_kind TEXT NOT NULL DEFAULT 'none' CHECK (auth_kind IN ('none', 'token')),
  credential_enc TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_team_code_sources_team
  ON ai_team_code_sources(user_group_id, last_used_at DESC, updated_at DESC);

ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS code_source_id TEXT;
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS code_branch TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS code_subdirectory TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS code_context_json TEXT;

UPDATE _schema_version SET version = 33;
