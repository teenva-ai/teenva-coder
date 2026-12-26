import unittest

from addresscheck.pipeline import CheckTimeout, check_file


class PipelineTest(unittest.TestCase):
    def test_looks_up_every_row(self):
        rows = [{"street": f"Storgatan {n}", "country": "SE"} for n in range(20)]
        accepted, rejected = check_file(rows, lambda street, country: (1, 2))
        self.assertEqual(len(accepted), 20)
        self.assertEqual(rejected, [])

    def test_slow_lookup_is_stopped(self):
        import time
        with self.assertRaises(CheckTimeout):
            check_file([{"street": "x", "country": "SE"}], lambda s, c: time.sleep(0.2), limit_s=0.02)
