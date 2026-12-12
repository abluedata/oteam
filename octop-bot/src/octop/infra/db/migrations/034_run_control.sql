-- One locked row per run. The checkpoint contains its dispatch leases, decisions
-- and unapplied requirements. Keep streamed text separate from that hot row.
CREATE TABLE IF NOT EXISTS control_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL UNIQUE,
    computer_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    current_run INTEGER NOT NULL DEFAULT 1 CHECK (current_run IN (0,1)),
    state_json TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_control_current
    ON control_runs(computer_id, target_type, target_id) WHERE current_run = 1;

CREATE TABLE IF NOT EXISTS control_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    computer_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    command_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES control_runs(run_id),
    digest TEXT NOT NULL,
    receipt_json TEXT NOT NULL,
    UNIQUE (computer_id, user_id, command_id)
);
CREATE INDEX IF NOT EXISTS idx_control_commands_run ON control_commands(run_id);

CREATE TABLE IF NOT EXISTS control_events (
    run_id TEXT NOT NULL REFERENCES control_runs(run_id),
    epoch INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    event_json TEXT NOT NULL,
    PRIMARY KEY (run_id, epoch, seq)
);

CREATE TABLE IF NOT EXISTS control_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES control_runs(run_id),
    message_id TEXT NOT NULL,
    speaker_id TEXT NOT NULL,
    content TEXT NOT NULL,
    byte_length INTEGER NOT NULL,
    UNIQUE (run_id, message_id, speaker_id)
);


-- Historical tasks retain the legacy scheduler. A new goal has a single control owner.
ALTER TABLE bot_groups ADD COLUMN control_scope TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS organization_workspaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL UNIQUE,
    scope_key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (scope_key, project_id)
);
CREATE TABLE IF NOT EXISTS organization_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL UNIQUE REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES organization_workspaces(workspace_id),
    owner_id INTEGER NOT NULL REFERENCES users(id),
    command_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (owner_id, command_id)
);
CREATE INDEX IF NOT EXISTS idx_org_workspace_goals ON organization_goals(workspace_id, id);
CREATE TABLE IF NOT EXISTS organization_resources (
    group_id TEXT NOT NULL REFERENCES organization_goals(group_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    allowed_action TEXT NOT NULL CHECK (allowed_action IN ('read', 'write')),
    revoked_at INTEGER,
    PRIMARY KEY (group_id, source_id)
);
CREATE TABLE IF NOT EXISTS organization_decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pending_id TEXT NOT NULL,
    seat_id TEXT NOT NULL,
    group_id TEXT NOT NULL REFERENCES organization_goals(group_id) ON DELETE CASCADE,
    requirements_version INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    confirmed_by INTEGER NOT NULL REFERENCES users(id),
    confirmed_at INTEGER NOT NULL,
    superseded_at INTEGER,
    UNIQUE(group_id, pending_id, seat_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_org_decisions ON organization_decisions(group_id, requirements_version);

-- A grant starts as an invitation. Claim and activation use conditional updates.
CREATE TABLE IF NOT EXISTS remote_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL UNIQUE,
    pairing_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    password_version INTEGER NOT NULL,
    mfa_version INTEGER NOT NULL,
    targets_json TEXT NOT NULL,
    code_digest TEXT UNIQUE,
    expires_at INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    public_key TEXT NOT NULL DEFAULT '',
    verification_code TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('invited','pending','approved','revoked')),
    grant_version INTEGER NOT NULL DEFAULT 0,
    session_version INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_remote_devices_user ON remote_devices(user_id, status);

UPDATE _schema_version SET version = 34;
