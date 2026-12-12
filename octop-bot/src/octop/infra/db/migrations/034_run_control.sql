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

UPDATE _schema_version SET version = 34;
