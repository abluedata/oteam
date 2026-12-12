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

UPDATE _schema_version SET version = 35;
