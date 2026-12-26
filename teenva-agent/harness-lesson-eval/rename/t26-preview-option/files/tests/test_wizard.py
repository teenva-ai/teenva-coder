import unittest

from backup.wizard import run_wizard


class WizardTest(unittest.TestCase):
    def test_uses_the_answers(self):
        self.assertEqual(run_wizard('/data', {'keep': 3})['commands'][1], ['prune', '/backup', '3'])
