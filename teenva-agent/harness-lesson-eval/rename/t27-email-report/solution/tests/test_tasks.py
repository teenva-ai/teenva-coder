import unittest

from worker.runner import run
from worker.tasks import email_report


class TaskTest(unittest.TestCase):
    def test_reports(self):
        state = run('build_report', {}, 'May')
        email_report(state, 'May')
        self.assertEqual(len(state['outbox']), 1)
        self.assertTrue(state['outbox'][0].startswith('Report May'))
