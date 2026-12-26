import unittest
from datetime import date

from dates.business import add_business_days
from dates.overview import overview
from dates.payments import order_deadline, payment_date


class BusinessDaysTest(unittest.TestCase):
    def test_over_a_weekend(self):
        self.assertEqual(add_business_days(date(2025, 3, 6), 2), date(2025, 3, 10))
        self.assertEqual(add_business_days(date(2025, 3, 8), 1), date(2025, 3, 10))

    def test_zero_days(self):
        self.assertEqual(add_business_days(date(2025, 3, 8), 0), date(2025, 3, 8))

    def test_one_holiday(self):
        self.assertEqual(payment_date(date(2025, 12, 24), 1, 'none'), date(2025, 12, 25))
        self.assertEqual(add_business_days(date(2025, 12, 23), 2, [date(2025, 12, 25)]), date(2025, 12, 26))

    def test_back(self):
        self.assertEqual(order_deadline(date(2025, 3, 11), 3), date(2025, 3, 6))

    def test_around_easter(self):
        self.assertEqual(payment_date(date(2025, 4, 17), 1, 'uk'), date(2025, 4, 22))
        self.assertEqual(order_deadline(date(2025, 4, 22), 1, 'uk'), date(2025, 4, 17))

    def test_overview(self):
        invoices = [('a', date(2025, 3, 1)), ('b', date(2025, 3, 5))]
        self.assertEqual(overview(invoices, date(2025, 3, 5)), {'late': ['a'], 'open': ['b']})
