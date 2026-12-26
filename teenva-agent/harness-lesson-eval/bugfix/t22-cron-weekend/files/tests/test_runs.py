import unittest
from datetime import datetime

from cron.runs import next_runs

THURSDAY = datetime(2025, 3, 6, 12, 0)


def days(line, count):
    return [run.strftime('%a %d') for run in next_runs(line, THURSDAY, count)]


class RunsTest(unittest.TestCase):
    def test_minutes(self):
        runs = next_runs('*/30 12 * * *', THURSDAY, 2)
        self.assertEqual(runs, [datetime(2025, 3, 6, 12, 30), datetime(2025, 3, 7, 12, 0)])

    def test_day_of_month(self):
        self.assertEqual(next_runs('0 0 29 2 *', THURSDAY, 1), [datetime(2028, 2, 29)])

    def test_weekdays(self):
        self.assertEqual(days('0 9 * * 1', 2), ['Mon 10', 'Mon 17'])
        self.assertEqual(days('0 9 * * 1-5', 3), ['Fri 07', 'Mon 10', 'Tue 11'])

    def test_sunday(self):
        self.assertEqual(days('0 9 * * 0', 2), ['Sun 09', 'Sun 16'])
        self.assertEqual(days('0 9 * * 7', 2), ['Sun 09', 'Sun 16'])

    def test_day_or_weekday(self):
        self.assertEqual(days('0 9 8 * 1', 2), ['Sat 08', 'Mon 10'])

    def test_out_of_range(self):
        with self.assertRaises(ValueError):
            next_runs('0 24 * * *', THURSDAY, 1)
