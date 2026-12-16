CREATE TABLE IF NOT EXISTS browser_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    resource TEXT NOT NULL DEFAULT '',
    UNIQUE(url, resource)
);
CREATE TABLE IF NOT EXISTS browser_grants (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
    page_id TEXT NOT NULL REFERENCES browser_pages(page_id),
    access TEXT NOT NULL CHECK(access IN ('control', 'view', 'deny')),
    version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(user_id, agent_id, page_id)
);

CREATE TABLE IF NOT EXISTS browser_shortcuts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shortcut_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL DEFAULT 1,
    disabled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_browser_shortcuts_user ON browser_shortcuts(user_id);

CREATE TABLE IF NOT EXISTS browser_shortcut_versions (
    shortcut_id TEXT NOT NULL REFERENCES browser_shortcuts(shortcut_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    page_id TEXT NOT NULL REFERENCES browser_pages(page_id),
    name TEXT NOT NULL,
    steps TEXT NOT NULL,
    PRIMARY KEY (shortcut_id, version)
);

CREATE TABLE IF NOT EXISTS browser_action_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    agent_id TEXT NOT NULL,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    policy_version INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_browser_events_user_agent ON browser_action_events(user_id,agent_id,id);

UPDATE _schema_version SET version = 38;
