from datetime import timedelta


def each_day(first, last):
    """All days from `first` to `last`, both included."""
    day = first
    while day <= last:
        yield day
        day += timedelta(days=1)


def is_open(day, rules):
    return day.isoweekday() not in rules.closed
