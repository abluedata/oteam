-- Octop-Bot × Intelligent Organization fusion schema (v28 PostgreSQL)
-- group_kind separates native free multi-bot chats ('chat') from ai-team deliverable tasks ('task').

ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS group_kind TEXT NOT NULL DEFAULT 'chat'
  CHECK (group_kind IN ('chat', 'task'));
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS user_group_id TEXT;
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS pipeline_roles_json TEXT;
CREATE INDEX IF NOT EXISTS idx_bot_groups_kind ON bot_groups(group_kind, user_group_id);

UPDATE bot_groups SET group_kind = 'task'
WHERE planner_agent_id IS NOT NULL
   OR group_id IN (SELECT DISTINCT group_id FROM deliverable_versions);

ALTER TABLE user_invites ADD COLUMN IF NOT EXISTS user_group_id TEXT;

UPDATE _schema_version SET version = 28;
