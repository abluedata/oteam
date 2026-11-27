-- Task soft-archive and classified halt reason columns (v30)

ALTER TABLE bot_groups ADD COLUMN archived_at INTEGER;
ALTER TABLE bot_groups ADD COLUMN halt_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_bot_groups_archived ON bot_groups(group_kind, archived_at);

UPDATE _schema_version SET version = 30;
