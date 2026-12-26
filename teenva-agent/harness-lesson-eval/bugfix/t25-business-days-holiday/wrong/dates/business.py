from datetime import timedelta

SATURDAY = 5


def is_weekend(day):
    return day.weekday() >= SATURDAY


def add_business_days(day, count, holidays=()):
    """Move `count` business days forward, or back when `count` is negative.

    Weekends and holidays are not business days. With a count of 0 the day stays as it is.
    """
    step = timedelta(days=1 if count > 0 else -1)
    current = day
    for _ in range(abs(count)):
        current += step
        while is_weekend(current):
            current += step
    for holiday in holidays:
        if min(day, current) <= holiday <= max(day, current) and holiday != day:
            current += step
            while is_weekend(current):
                current += step
    return current
