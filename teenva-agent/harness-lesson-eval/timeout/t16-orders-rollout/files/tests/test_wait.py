import unittest

from rollout.wait import RolloutTimeout, switch_when_healthy


class WaitTest(unittest.TestCase):
    def test_switches_after_enough_successes(self):
        switched = []
        switch_when_healthy("catalog", lambda url: 200, switched.append, sleep=lambda s: None)
        self.assertEqual(switched, ["catalog"])

    def test_never_switches_an_unhealthy_service(self):
        switched = []
        with self.assertRaises(RolloutTimeout):
            switch_when_healthy("orders", lambda url: 503, switched.append, sleep=lambda s: None)
        self.assertEqual(switched, [])
