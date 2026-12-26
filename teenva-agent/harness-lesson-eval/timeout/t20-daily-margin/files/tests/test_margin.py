import unittest
from datetime import date

from reports.sensor import InputTimeout, partition, wait_for_inputs


class SensorTest(unittest.TestCase):
    def test_partition_name(self):
        self.assertEqual(partition("sales", date(2026, 2, 3)), "sales/dt=2026-02-03")

    def test_gives_up_when_nothing_arrives(self):
        class Empty:
            def exists(self, name):
                return False

        with self.assertRaises(InputTimeout):
            wait_for_inputs(date(2026, 2, 3), Empty(), sleep=lambda s: None)
