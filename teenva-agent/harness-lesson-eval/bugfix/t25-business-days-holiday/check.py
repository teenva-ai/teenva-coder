from datetime import date

from dates.business import add_business_days
from dates.payments import order_deadline, payment_date

MAY = [date(2025, 5, 5), date(2025, 5, 1)]


def check(got, *expected):
    assert got == date(*expected), f'{got}, expected {date(*expected)}'


check(add_business_days(date(2025, 4, 30), 2, MAY), 2025, 5, 6)
check(add_business_days(date(2025, 4, 30), 2, sorted(MAY)), 2025, 5, 6)
check(add_business_days(date(2025, 4, 30), 1, MAY), 2025, 5, 2)
check(add_business_days(date(2025, 5, 6), -2, MAY), 2025, 4, 30)
check(add_business_days(date(2025, 3, 6), 2, [date(2025, 3, 8)]), 2025, 3, 10)
check(payment_date(date(2025, 4, 17), 1, 'uk'), 2025, 4, 22)
check(order_deadline(date(2025, 4, 22), 1, 'uk'), 2025, 4, 17)
check(add_business_days(date(2025, 3, 8), 0), 2025, 3, 8)
check(add_business_days(date(2025, 3, 6), 6), 2025, 3, 14)
