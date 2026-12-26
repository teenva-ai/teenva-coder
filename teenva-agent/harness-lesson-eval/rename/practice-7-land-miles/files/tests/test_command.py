import unittest

from units.command import run


class CommandTest(unittest.TestCase):
    def test_runs(self):
        self.assertEqual(run('9.144 in yards'), '10.0 yards')
        self.assertEqual(run('1 in cubits'), 'unknown unit cubits')
