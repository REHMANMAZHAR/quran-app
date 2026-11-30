-- QuranToSoul: isolated Quran Foundation Content Sync storage.
-- This stores only the quran_core:1 resource. It does not alter existing app tables.

CREATE TABLE IF NOT EXISTS qf_sync_state (
  resource_group TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  sync_token TEXT,
  last_synced_at TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'never',
  last_error TEXT,
  lock_until TEXT,
  PRIMARY KEY (resource_group, resource_id)
);

CREATE TABLE IF NOT EXISTS qf_content_records (
  resource_group TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  record_type TEXT NOT NULL,
  record_key TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (resource_group, resource_id, record_type, record_key)
);

CREATE INDEX IF NOT EXISTS idx_qf_records_verse
  ON qf_content_records (resource_group, resource_id, record_type);

CREATE TABLE IF NOT EXISTS qf_content_stage (
  run_id TEXT NOT NULL,
  resource_group TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  record_type TEXT NOT NULL,
  record_key TEXT NOT NULL,
  record_json TEXT NOT NULL,
  PRIMARY KEY (run_id, resource_group, resource_id, record_type, record_key)
);

INSERT OR IGNORE INTO qf_sync_state (resource_group, resource_id, last_status)
VALUES ('quran_core', 1, 'never');
