CREATE TABLE IF NOT EXISTS bot_group_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id TEXT NOT NULL UNIQUE,
  group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_agent TEXT,
  to_agent TEXT NOT NULL,
  parent_call_id TEXT,
  depth INTEGER NOT NULL,
  task TEXT NOT NULL,
  expect TEXT NOT NULL DEFAULT '',
  goal_task_id TEXT,
  status TEXT NOT NULL,
  result_message_id TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bot_group_calls_turn ON bot_group_calls(group_id, request_id, status);

ALTER TABLE bot_groups ADD COLUMN max_hops INTEGER NOT NULL DEFAULT 8;
ALTER TABLE bot_group_turns ADD COLUMN hops INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_group_turns ADD COLUMN paused TEXT;

UPDATE _schema_version SET version = 32;
