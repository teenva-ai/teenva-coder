import unittest
from datetime import date

from library.fines import fine_for
from library.letter import reminder
from library.loans import due_date
from library.rules import RULES


class FinesTest(unittest.TestCase):
    def test_in_time(self):
        self.assertEqual(fine_for(date(2025, 3, 7), date(2025, 3, 7), RULES), 0)
        self.assertEqual(fine_for(date(2025, 3, 7), date(2025, 3, 3), RULES), 0)

    def test_maximum(self):
        self.assertEqual(fine_for(date(2025, 1, 6), date(2025, 3, 7), RULES), 500)

    def test_over_the_weekend(self):
        self.assertEqual(fine_for(date(2025, 3, 7), date(2025, 3, 10), RULES), 40)

    def test_due_date(self):
        self.assertEqual(due_date(date(2025, 3, 5), RULES), date(2025, 3, 26))

    def test_reminder(self):
        self.assertEqual(reminder('Emma', date(2025, 3, 7), date(2025, 3, 5), RULES), 'Please return "Emma" by 2025-03-07.')
        self.assertEqual(reminder('Emma', date(2025, 1, 6), date(2025, 3, 7), RULES), '"Emma" was due on 2025-01-06. The fine is 5.00.')
