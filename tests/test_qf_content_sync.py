import pathlib
import sqlite3
import unittest
from scripts.qf_content_sync import validate_snapshot, qf_url, SyncError, EXPECTED, TOTAL

class SnapshotValidationTests(unittest.TestCase):
    def test_accepts_exact_quran_core_counts(self):
        records=[]
        for kind,count in EXPECTED.items():
            records.extend({"record_type":kind,"id":str(i)} for i in range(count))
        result,sequence=validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":None,"sync_sequence":98234,"records":records})
        self.assertEqual(len(result),TOTAL)
        self.assertEqual(sequence,98234)

    def test_rejects_missing_sync_sequence(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":None,"records":[]})

    def test_rejects_non_null_quran_core_content_id(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":123,"sync_sequence":1,"records":[]})

    def test_rejects_missing_content_id_field(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"sync_sequence":1,"records":[]})

    def test_qf_url_accepts_documented_relative_snapshot_path(self):
        self.assertEqual(qf_url("/api/v4/resources/snapshots/quran_core/1"),
                         "https://apis.quran.foundation/content/api/v4/resources/snapshots/quran_core/1")

    def test_qf_url_rejects_untrusted_absolute_host(self):
        with self.assertRaises(SyncError):
            qf_url("https://attacker.example/content/api/v4/steal")

    def test_rejects_wrong_resource(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"translations","resource_id":1,"resource_content_id":None,"sync_sequence":1,"records":[]})

    def test_rejects_wrong_counts(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":None,"sync_sequence":1,"records":[]})

    def test_d1_schema_executes_and_has_private_checkpoint_fields(self):
        root=pathlib.Path(__file__).resolve().parents[1]
        sql=(root/"workers/qf-content-sync/schema.sql").read_text(encoding="utf-8")
        db=sqlite3.connect(":memory:")
        db.executescript(sql)
        columns={row[1] for row in db.execute("PRAGMA table_info(qf_sync_runs)")}
        self.assertTrue({"snapshot_sequence","next_offset","bootstrap_sync_token"}.issubset(columns))
        state_columns={row[1] for row in db.execute("PRAGMA table_info(qf_sync_state)")}
        self.assertIn("sync_token",state_columns)

if __name__=="__main__": unittest.main()
