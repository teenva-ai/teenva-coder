import tempfile
import unittest

from watcher.dropbox import is_stable
from watcher.settlement import SettlementTimeout, wait_for_file


class SettlementTest(unittest.TestCase):
    def test_stable_needs_equal_sizes(self):
        self.assertFalse(is_stable([1, 2, 2], 3))
        self.assertTrue(is_stable([1, 2, 2, 2], 3))

    def test_gives_up_without_a_file(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaises(SettlementTimeout):
                wait_for_file(folder, "0412", sleep=lambda s: None)
