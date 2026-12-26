from payroll.hours import night_hours, worked_hours
from payroll.pay import shift_pay, week_pay


def check(got, expected):
    assert abs(got - expected) < 1e-6, f'{got}, expected {expected}'


check(shift_pay('22:00', '06:00', 20, 5), 200)
check(shift_pay('18:00', '02:00', 20, 5), 180)
check(shift_pay('23:30', '07:30', 20, 6), 199)
check(shift_pay('20:00', '00:00', 10, 1), 42)
check(shift_pay('14:00', '08:00', 10, 1), 188)
check(worked_hours('22:00', '06:00'), 8)
check(night_hours('22:00', '06:00'), 8)
check(week_pay([('22:00', '06:00'), ('09:00', '17:00')], 20, 5), 360)
check(shift_pay('04:30', '12:00', 20, 2), 153)
check(shift_pay('09:00', '17:30', 20, 5), 170)
