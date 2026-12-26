import unittest

from enrich.job import enrich
from enrich.limiter import RateLimiter


class Clock:
    t = 0.0

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds


class JobTest(unittest.TestCase):
    def test_adds_the_region(self):
        rows = [{"postcode": "111"}, {"postcode": "222"}]
        self.assertEqual([r["region"] for r in enrich(rows, lambda code: "R" + code, Clock())], ["R111", "R222"])

    def test_limiter_spreads_calls(self):
        clock = Clock()
        limiter = RateLimiter(60, 1, clock)
        for _ in range(4):
            limiter.wait()
        self.assertAlmostEqual(clock.t, 3.0)
