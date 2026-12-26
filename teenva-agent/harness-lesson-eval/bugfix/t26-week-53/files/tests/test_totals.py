import unittest
from datetime import date

from weeks.chart import chart, running_total
from weeks.steps import week_range
from weeks.totals import weekly_totals


class TotalsTest(unittest.TestCase):
    def test_empty_weeks(self):
        entries = [(date(2024, 2, 12), 3), (date(2024, 2, 18), 4), (date(2024, 2, 26), 1)]
        self.assertEqual(
            weekly_totals(entries, date(2024, 2, 12), date(2024, 3, 3)),
            {'2024-W07': 7, '2024-W08': 0, '2024-W09': 1},
        )

    def test_entries_outside(self):
        self.assertEqual(weekly_totals([(date(2024, 5, 1), 9)], date(2024, 2, 12), date(2024, 2, 18)), {'2024-W07': 0})

    def test_new_year(self):
        self.assertEqual(week_range('2022-W51', '2023-W02'), ['2022-W51', '2022-W52', '2023-W01', '2023-W02'])

    def test_chart(self):
        self.assertEqual(chart({'2024-W07': 4, '2024-W08': 2}, width=4), ['2024-W07 |####', '2024-W08 |##'])
        self.assertEqual(running_total({'a': 1, 'b': 0, 'c': 2}), {'a': 1, 'b': 1, 'c': 3})
