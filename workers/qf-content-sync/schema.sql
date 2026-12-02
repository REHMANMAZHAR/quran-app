-- QuranToSoul QF Content Sync private staging/checkpoint schema.
-- Apply only after explicit deployment approval; this file is NOT auto-applied.
CREATE TABLE IF NOT EXISTS qf_sync_state (
 resource_group TEXT NOT NULL, resource_id INTEGER NOT NULL, active_run_id TEXT,
 last_synced_at TEXT, record_count INTEGER NOT NULL DEFAULT 0,
 last_status TEXT NOT NULL DEFAULT 'never', last_error TEXT, sync_token TEXT,
 PRIMARY KEY(resource_group,resource_id)
);
CREATE TABLE IF NOT EXISTS qf_sync_runs (
 run_id TEXT PRIMARY KEY, resource_group TEXT NOT NULL, resource_id INTEGER NOT NULL,
 expected_count INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
 activated_at TEXT, snapshot_sequence INTEGER, next_offset INTEGER NOT NULL DEFAULT 0,
 rows_written_total INTEGER NOT NULL DEFAULT 0, bootstrap_sync_token TEXT
);
CREATE TABLE IF NOT EXISTS qf_content_records (
 run_id TEXT NOT NULL, record_type TEXT NOT NULL, record_key TEXT NOT NULL,
 record_json TEXT NOT NULL, PRIMARY KEY(run_id,record_type,record_key)
);
CREATE INDEX IF NOT EXISTS idx_qf_content_run_type ON qf_content_records(run_id,record_type);
INSERT OR IGNORE INTO qf_sync_state(resource_group,resource_id,last_status)
VALUES('quran_core',1,'never');
