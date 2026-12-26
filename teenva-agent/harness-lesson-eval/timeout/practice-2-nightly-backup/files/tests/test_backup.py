import tempfile
import unittest
from pathlib import Path

from backup.run import run_backup
from backup.status import describe


class BackupTest(unittest.TestCase):
    def test_copies_files_and_frees_the_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "in" / "sub").mkdir(parents=True)
            (root / "in" / "sub" / "a.txt").write_text("a")
            self.assertEqual(run_backup(root / "in", root / "out", root / "lock"), 1)
            self.assertEqual((root / "out" / "sub" / "a.txt").read_text(), "a")
            self.assertEqual(describe(root / "lock"), "idle")
