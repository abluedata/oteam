-- Schema v39: anchor linked tasks to their originating conversation message.

ALTER TABLE organization_message_links ADD COLUMN IF NOT EXISTS source_message_id TEXT;

UPDATE _schema_version SET version = 39;
