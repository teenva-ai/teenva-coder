from datetime import date

from library.fines import fine_for
from library.rules import RULES, Rules


def check(due, returned, expected, rules=RULES):
    got = fine_for(date(2025, 3, due), date(2025, 3, returned), rules)
    assert got == expected, f'{due} to {returned}: {got}, expected {expected}'


check(7, 10, 40)
check(3, 4, 20)
check(8, 9, 0)
check(8, 10, 20)
check(9, 10, 20)
check(7, 7, 0)
check(3, 10, 120)
check(3, 10, 70, Rules(per_day=10, maximum=500))
check(7, 11, 20, Rules(per_day=10, maximum=500, closed=frozenset({1, 7})))
