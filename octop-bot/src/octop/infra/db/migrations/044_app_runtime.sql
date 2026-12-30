-- One policy per app. Draft rows never enter the shared, released dataset.
CREATE TABLE IF NOT EXISTS workspace_app_access (
    app_id TEXT PRIMARY KEY REFERENCES workspace_apps(app_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    policy TEXT NOT NULL,
    endpoint TEXT NOT NULL DEFAULT '',
    credential TEXT,
    interval_minutes INTEGER NOT NULL DEFAULT 0,
    next_run INTEGER NOT NULL DEFAULT 0,
    last_run INTEGER NOT NULL DEFAULT 0,
    last_status TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_workspace_app_access_due ON workspace_app_access(next_run);

CREATE TABLE IF NOT EXISTS workspace_app_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL UNIQUE,
    app_id TEXT NOT NULL REFERENCES workspace_apps(app_id) ON DELETE CASCADE,
    draft INTEGER NOT NULL CHECK (draft IN (0, 1)),
    table_name TEXT NOT NULL,
    tracking_key TEXT,
    content TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_app_records_scope
    ON workspace_app_records(app_id, draft, table_name, record_id);

UPDATE _schema_version SET version = 44;
