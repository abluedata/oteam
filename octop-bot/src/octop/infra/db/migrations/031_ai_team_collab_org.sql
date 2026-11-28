ALTER TABLE bot_groups ADD COLUMN creator_user_id INTEGER;
ALTER TABLE bot_groups ADD COLUMN approver_user_id INTEGER;
ALTER TABLE bot_groups ADD COLUMN conflict_json TEXT;
ALTER TABLE bot_groups ADD COLUMN execution_json TEXT;
ALTER TABLE bot_groups ADD COLUMN error_message TEXT NOT NULL DEFAULT '';
ALTER TABLE user_group_member ADD COLUMN role_title TEXT NOT NULL DEFAULT '';
ALTER TABLE user_group_member ADD COLUMN responsibility TEXT NOT NULL DEFAULT '';
ALTER TABLE deliverable_versions ADD COLUMN author_label TEXT NOT NULL DEFAULT '';
ALTER TABLE deliverable_versions ADD COLUMN check_fixed TEXT NOT NULL DEFAULT '';
ALTER TABLE deliverable_versions ADD COLUMN check_attention TEXT NOT NULL DEFAULT '';
ALTER TABLE team_experiences ADD COLUMN author_user_id INTEGER;
ALTER TABLE bot_groups ADD COLUMN pipeline_stage_v30 TEXT;
UPDATE bot_groups SET pipeline_stage_v30 = pipeline_stage;
ALTER TABLE bot_groups DROP COLUMN pipeline_stage;
ALTER TABLE bot_groups ADD COLUMN pipeline_stage TEXT NOT NULL DEFAULT 'planning';
UPDATE bot_groups SET pipeline_stage = pipeline_stage_v30;
ALTER TABLE bot_groups DROP COLUMN pipeline_stage_v30;
UPDATE bot_groups SET creator_user_id = user_id WHERE creator_user_id IS NULL;
UPDATE bot_groups SET approver_user_id = user_id WHERE approver_user_id IS NULL;
UPDATE team_experiences SET author_user_id = COALESCE(reviewed_by, 1) WHERE author_user_id IS NULL;
UPDATE bot_groups SET error_message = COALESCE(NULLIF(halt_reason, ''), error_message), pipeline_stage = 'error'
WHERE pipeline_stage = 'halted';
ALTER TABLE bot_groups DROP COLUMN budget_limit_cents;
ALTER TABLE bot_groups DROP COLUMN budget_used_cents;
ALTER TABLE bot_groups DROP COLUMN max_revisions;
ALTER TABLE bot_groups DROP COLUMN halt_reason;
CREATE TABLE IF NOT EXISTS task_collaborators (
  group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  focus TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'revised', 'confirmed')),
  last_comment TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_task_collaborators_user ON task_collaborators(user_id, status);

CREATE TABLE IF NOT EXISTS task_human_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  context TEXT NOT NULL DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered')),
  answer TEXT NOT NULL DEFAULT '',
  saved_req_id TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_task_human_requests_group ON task_human_requests(group_id, status);
CREATE INDEX IF NOT EXISTS idx_task_human_requests_target ON task_human_requests(target_user_id, status);

UPDATE _schema_version SET version = 31;
