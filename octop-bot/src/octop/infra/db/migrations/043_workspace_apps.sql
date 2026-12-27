-- Drafts live in the author's workspace. Reviews and releases point to frozen snapshots.
CREATE TABLE IF NOT EXISTS workspace_apps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    brief TEXT NOT NULL,
    audience TEXT NOT NULL CHECK (audience IN ('internal', 'external')),
    template TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    pending_version INTEGER NOT NULL DEFAULT 0,
    last_version INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_apps_owner ON workspace_apps(owner_id);

CREATE TABLE IF NOT EXISTS workspace_app_versions (
    app_id TEXT NOT NULL REFERENCES workspace_apps(app_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    html TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('pending', 'approved', 'returned', 'withdrawn')),
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (app_id, version)
);

CREATE TABLE IF NOT EXISTS workspace_app_documents (
    app_id TEXT NOT NULL REFERENCES workspace_apps(app_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    PRIMARY KEY (app_id, user_id)
);

CREATE TABLE IF NOT EXISTS workspace_app_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    app_id TEXT NOT NULL REFERENCES workspace_apps(app_id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_app_events_app ON workspace_app_events(app_id, id);

UPDATE _schema_version SET version = 43;
