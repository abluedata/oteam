-- Conversation ownership is independent of who reviews the task.
CREATE TABLE IF NOT EXISTS task_chat_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL UNIQUE REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    source_message_id TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_chat_sources
    ON task_chat_sources(created_by, source_id, created_at, id);

-- All executors in one successful turn hand off the same final version.
CREATE TABLE IF NOT EXISTS deliverable_handoffs (
    group_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (group_id, request_id),
    FOREIGN KEY (group_id, request_id) REFERENCES bot_group_turns(group_id, request_id) ON DELETE CASCADE,
    FOREIGN KEY (group_id, version) REFERENCES deliverable_versions(group_id, version) ON DELETE CASCADE
);

UPDATE _schema_version SET version = 42;
