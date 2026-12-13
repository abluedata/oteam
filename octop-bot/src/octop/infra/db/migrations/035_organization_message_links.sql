CREATE TABLE IF NOT EXISTS organization_message_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL REFERENCES organization_goals(group_id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('chat_thread', 'bot_group')),
    source_id TEXT NOT NULL,
    agent_id TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    UNIQUE (group_id, source_kind, source_id)
);

CREATE INDEX IF NOT EXISTS idx_org_msg_links_source
    ON organization_message_links(source_kind, source_id, created_at, id);

UPDATE _schema_version SET version = 35;
