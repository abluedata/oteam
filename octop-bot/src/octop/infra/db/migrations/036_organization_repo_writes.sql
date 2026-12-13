CREATE TABLE IF NOT EXISTS organization_repo_writes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    write_id TEXT NOT NULL UNIQUE,
    group_id TEXT NOT NULL REFERENCES organization_goals(group_id) ON DELETE CASCADE,
    run_id TEXT NOT NULL DEFAULT '',
    step_id TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL,
    agent_id TEXT NOT NULL DEFAULT '',
    actor_user_id INTEGER NOT NULL REFERENCES users(id),
    rel_path TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
    before_sha256 TEXT NOT NULL DEFAULT '',
    after_sha256 TEXT NOT NULL DEFAULT '',
    bytes_written INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_repo_writes_group_source
    ON organization_repo_writes(group_id, source_id, created_at, id);

CREATE TABLE IF NOT EXISTS organization_write_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL UNIQUE,
    group_id TEXT NOT NULL REFERENCES organization_goals(group_id) ON DELETE CASCADE,
    run_id TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL,
    agent_id TEXT NOT NULL DEFAULT '',
    rel_path TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
    decided_by INTEGER REFERENCES users(id),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_org_write_req_group
    ON organization_write_requests(group_id, status, created_at, id);

UPDATE _schema_version SET version = 36;
