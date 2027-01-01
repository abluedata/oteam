CREATE TABLE IF NOT EXISTS team_sops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sop_id TEXT NOT NULL UNIQUE,
    user_group_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    draft_json TEXT NOT NULL,
    draft_revision INTEGER NOT NULL DEFAULT 1,
    published_version INTEGER NOT NULL DEFAULT 0,
    published_version_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    source_label TEXT NOT NULL DEFAULT '',
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_sops_team ON team_sops(user_group_id, id);

CREATE TABLE IF NOT EXISTS team_sop_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version_id TEXT NOT NULL UNIQUE,
    sop_id TEXT NOT NULL REFERENCES team_sops(sop_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    graph_json TEXT NOT NULL,
    graph_hash TEXT NOT NULL,
    published_by INTEGER NOT NULL,
    published_at INTEGER NOT NULL,
    UNIQUE(sop_id, version)
);

-- Runs own their snapshots, including referenced subflows, after template deletion.
CREATE TABLE IF NOT EXISTS task_sop_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL UNIQUE,
    group_id TEXT NOT NULL UNIQUE REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    sop_id TEXT NOT NULL,
    sop_version_id TEXT NOT NULL,
    sop_name TEXT NOT NULL,
    sop_version INTEGER NOT NULL,
    graph_json TEXT NOT NULL,
    node_states_json TEXT NOT NULL,
    rework_counts_json TEXT NOT NULL DEFAULT '{}',
    max_rework_cycles INTEGER NOT NULL DEFAULT 3,
    active_node_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sop_node_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL REFERENCES task_sop_runs(run_id) ON DELETE CASCADE,
    group_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    node_kind TEXT NOT NULL,
    check_id TEXT NOT NULL DEFAULT '',
    command_argv_json TEXT NOT NULL DEFAULT '[]',
    exit_code INTEGER,
    passed INTEGER NOT NULL,
    summary TEXT NOT NULL,
    checks_json TEXT NOT NULL DEFAULT '[]',
    stdout_excerpt TEXT NOT NULL DEFAULT '',
    stderr_excerpt TEXT NOT NULL DEFAULT '',
    artifact_title TEXT NOT NULL DEFAULT '',
    artifact_content TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(run_id, node_id, attempt)
);

CREATE TABLE IF NOT EXISTS sop_transitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transition_id TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL REFERENCES task_sop_runs(run_id) ON DELETE CASCADE,
    group_id TEXT NOT NULL,
    edge_id TEXT NOT NULL DEFAULT '',
    from_node_id TEXT NOT NULL DEFAULT '',
    to_node_id TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    actor_name TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    receipt_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sop_transitions_run ON sop_transitions(run_id, id);

CREATE TABLE IF NOT EXISTS sop_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL REFERENCES task_sop_runs(run_id) ON DELETE CASCADE,
    group_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    receipt_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    content_text TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sop_artifacts_run ON sop_artifacts(run_id, id);

UPDATE _schema_version SET version = 44;
