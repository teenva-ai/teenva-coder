from datetime import datetime

from cron.runs import next_runs

THURSDAY = datetime(2025, 3, 6, 12, 0)


def check(weekdays, *expected):
    got = [run.day for run in next_runs(f'0 9 * * {weekdays}', THURSDAY, len(expected))]
    assert got == list(expected), f'{weekdays}: {got}, expected {list(expected)}'


assert next_runs('0 9 * * 5-7', THURSDAY, 3) == [datetime(2025, 3, 7, 9), datetime(2025, 3, 8, 9), datetime(2025, 3, 9, 9)]
check('0', 9, 16)
check('7', 9, 16)
check('0-2', 9, 10, 11, 16)
check('6,7', 8, 9, 15)
check('1-5', 7, 10, 11, 12, 13, 14, 17)
check('*', 7, 8, 9, 10)
assert [run.day for run in next_runs('0 9 8 * 1', THURSDAY, 2)] == [8, 10]
