import tempfile
import unittest
from pathlib import Path

from lab import results


class ResultsTest(unittest.TestCase):
    def test_gives_up(self):
        now = [0]
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(TimeoutError):
                results.wait_for_result(Path(tmp), "S1", clock=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s))


if __name__ == "__main__":
    unittest.main()
