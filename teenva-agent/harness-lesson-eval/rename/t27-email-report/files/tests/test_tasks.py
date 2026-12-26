import unittest

from worker.runner import run
from worker.tasks import send_report


class TaskTest(unittest.TestCase):
    def test_reports(self):
        state = run('build_report', {}, 'May')
        send_report(state, 'May')
        self.assertEqual(len(state['outbox']), 1)
        self.assertTrue(state['outbox'][0].startswith('Report May'))
