import unittest

from payroll.hours import night_hours, worked_hours
from payroll.overtime import overtime_hours
from payroll.pay import shift_pay, week_pay
from payroll.slip import pay_slip


class PayTest(unittest.TestCase):
    def test_day_shift(self):
        self.assertEqual(worked_hours('09:00', '17:30'), 8.5)
        self.assertEqual(night_hours('09:00', '17:30'), 0)
        self.assertEqual(shift_pay('09:00', '17:30', 20, 5), 170)

    def test_early_and_late(self):
        self.assertEqual(night_hours('04:30', '12:00'), 1.5)
        self.assertEqual(night_hours('18:00', '23:00'), 1)
        self.assertEqual(shift_pay('18:00', '23:00', 20, 5), 105)

    def test_week(self):
        self.assertEqual(week_pay([('09:00', '17:00'), ('05:00', '09:00')], 10, 2), 122)

    def test_slip(self):
        self.assertEqual(pay_slip('Ann', [('09:00', '17:30')], 20), ['Name: Ann', 'Hours: 8.5', 'Night hours: 0', 'Pay: 170.00'])

    def test_overtime(self):
        self.assertEqual(overtime_hours([('08:00', '18:00')] * 5), 10)
        self.assertEqual(overtime_hours([('08:00', '18:00')]), 0)

    def test_invalid_time(self):
        with self.assertRaises(ValueError):
            worked_hours('09:00', '25:00')
