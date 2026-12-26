from datetime import date

from weeks.totals import weekly_totals


def check(entries, first, last, expected):
    got = weekly_totals(entries, first, last)
    assert got == expected, f'{got}, expected {expected}'


check([(date(2020, 12, 30), 5), (date(2021, 1, 2), 7)], date(2020, 12, 21), date(2021, 1, 10), {'2020-W52': 0, '2020-W53': 12, '2021-W01': 0})
check([(date(2026, 12, 31), 1), (date(2027, 1, 3), 2), (date(2027, 1, 4), 4)], date(2026, 12, 28), date(2027, 1, 4), {'2026-W53': 3, '2027-W01': 4})
check([(date(2024, 12, 29), 1), (date(2024, 12, 30), 2), (date(2025, 1, 5), 3)], date(2024, 12, 23), date(2025, 1, 6), {'2024-W52': 1, '2025-W01': 5, '2025-W02': 0})
check([(date(2023, 1, 1), 6)], date(2022, 12, 26), date(2023, 1, 2), {'2022-W52': 6, '2023-W01': 0})
check([(date(2024, 2, 12), 3)], date(2024, 2, 12), date(2024, 2, 20), {'2024-W07': 3, '2024-W08': 0})
