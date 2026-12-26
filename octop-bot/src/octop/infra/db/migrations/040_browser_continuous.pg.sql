ALTER TABLE browser_grants ADD COLUMN IF NOT EXISTS continuous INTEGER NOT NULL DEFAULT 0 CHECK (continuous IN (0, 1));
UPDATE _schema_version SET version = 40;
