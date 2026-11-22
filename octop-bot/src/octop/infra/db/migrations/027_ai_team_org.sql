-- Intelligent Organization (ai-team) schema extensions for Octop Bot (v27)

ALTER TABLE threads ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('private', 'public'));
CREATE INDEX IF NOT EXISTS idx_threads_project_vis ON threads(project_id, visibility, last_active DESC);

CREATE TABLE IF NOT EXISTS bot_group_citations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  source_thread_id  TEXT NOT NULL,
  source_msg_pk     INTEGER NOT NULL,
  source_message_id TEXT,
  owner_user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_name        TEXT NOT NULL DEFAULT '',
  quote_excerpt     TEXT NOT NULL,
  requirement_id    TEXT,
  created_at        INTEGER NOT NULL,
  UNIQUE(group_id, source_msg_pk)
);
CREATE INDEX IF NOT EXISTS idx_bot_group_citations_group ON bot_group_citations(group_id);

CREATE TABLE IF NOT EXISTS project_requirements (
  req_id            TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL DEFAULT 'default',
  source_thread_id  TEXT NOT NULL,
  source_msg_pk     INTEGER NOT NULL,
  title             TEXT NOT NULL,
  statement         TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'revoked')),
  version           INTEGER NOT NULL DEFAULT 1,
  confirmed_by      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmed_by_name TEXT NOT NULL DEFAULT '',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proj_req_project ON project_requirements(project_id, status);

CREATE TABLE IF NOT EXISTS group_requirement_bindings (
  group_id          TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  req_id            TEXT NOT NULL REFERENCES project_requirements(req_id) ON DELETE CASCADE,
  bound_version     INTEGER NOT NULL,
  stale_alerted     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, req_id)
);

ALTER TABLE bot_groups ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE bot_groups ADD COLUMN planner_agent_id TEXT;
ALTER TABLE bot_groups ADD COLUMN executor_agent_id TEXT;
ALTER TABLE bot_groups ADD COLUMN checker_agent_id TEXT;
ALTER TABLE bot_groups ADD COLUMN pipeline_stage TEXT NOT NULL DEFAULT 'planning'
  CHECK (pipeline_stage IN ('planning', 'need_info', 'executing', 'checking', 'awaiting_human', 'approved', 'halted'));
ALTER TABLE bot_groups ADD COLUMN revision_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_groups ADD COLUMN max_revisions INTEGER NOT NULL DEFAULT 2;
ALTER TABLE bot_groups ADD COLUMN budget_limit_cents INTEGER NOT NULL DEFAULT 2500;
ALTER TABLE bot_groups ADD COLUMN budget_used_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_groups ADD COLUMN current_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS deliverable_versions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  version           INTEGER NOT NULL,
  title             TEXT NOT NULL,
  content_md        TEXT NOT NULL,
  content_hash      TEXT NOT NULL,
  page_summary      TEXT NOT NULL DEFAULT '正文 8/10 页 ✓',
  input_doc_name    TEXT NOT NULL DEFAULT '客户访谈记录.md',
  author_agent_id   TEXT NOT NULL,
  checker_agent_id  TEXT,
  checker_verdict   TEXT NOT NULL DEFAULT 'pending' CHECK (checker_verdict IN ('pending', 'passed', 'rejected')),
  checker_summary   TEXT NOT NULL DEFAULT '',
  human_status      TEXT NOT NULL DEFAULT 'pending' CHECK (human_status IN ('pending', 'approved', 'rejected', 'superseded')),
  human_reviewer_id INTEGER REFERENCES users(id),
  human_comment     TEXT NOT NULL DEFAULT '',
  citations_json    TEXT NOT NULL DEFAULT '[]',
  experiences_json  TEXT NOT NULL DEFAULT '[]',
  created_at        INTEGER NOT NULL,
  reviewed_at       INTEGER,
  UNIQUE(group_id, version)
);
CREATE INDEX IF NOT EXISTS idx_deliverable_versions_group ON deliverable_versions(group_id, version DESC);

CREATE TABLE IF NOT EXISTS team_experiences (
  exp_id                TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL DEFAULT 'default',
  title                 TEXT NOT NULL,
  applicable_when       TEXT NOT NULL,
  not_applicable_when   TEXT NOT NULL,
  action_steps          TEXT NOT NULL,
  source_group_id       TEXT,
  source_revision_note  TEXT NOT NULL DEFAULT '',
  reviewed_by           INTEGER REFERENCES users(id),
  reviewed_by_name      TEXT NOT NULL DEFAULT '',
  status                TEXT NOT NULL DEFAULT 'candidate'
                        CHECK (status IN ('candidate', 'published', 'disabled')),
  version               INTEGER NOT NULL DEFAULT 1,
  usage_feedback_json   TEXT NOT NULL DEFAULT '[]',
  created_at            INTEGER NOT NULL,
  published_at          INTEGER,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_exp_status ON team_experiences(status, project_id);

UPDATE _schema_version SET version = 27;
