import unittest
from scripts.qf_content_sync import validate_snapshot, SyncError, EXPECTED, TOTAL

class SnapshotValidationTests(unittest.TestCase):
    def test_accepts_exact_quran_core_counts(self):
        records=[]
        for kind,count in EXPECTED.items():
            records.extend({"record_type":kind,"id":str(i)} for i in range(count))
        result,cid=validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":"snapshot-abc","records":records})
        self.assertEqual(len(result),TOTAL)
        self.assertEqual(cid,"snapshot-abc")

    def test_rejects_missing_content_id(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"records":[]})

    def test_rejects_wrong_resource(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"translations","resource_id":1,"resource_content_id":"x","records":[]})

    def test_rejects_wrong_counts(self):
        with self.assertRaises(SyncError):
            validate_snapshot({"resource_group":"quran_core","resource_id":1,"resource_content_id":"x","records":[]})

if __name__=="__main__": unittest.main()
