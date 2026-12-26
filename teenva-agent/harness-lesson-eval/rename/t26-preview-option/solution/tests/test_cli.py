import unittest

from backup.cli import main


class CliTest(unittest.TestCase):
    def test_plans_a_backup(self):
        plan = main(['/data'])
        self.assertEqual(plan['commands'][1], ['prune', '/backup', '7'])

    def test_can_only_show(self):
        plan = main(['/data', '--preview'])
        self.assertEqual(plan['commands'], [['rsync', '--archive', '--delete', '--dry-run', '/data', '/backup']])
