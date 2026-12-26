from datetime import date

from weeks.keys import make_key, split_key


def next_week(key):
    year, week = split_key(key)
    if week >= date(year, 12, 28).isocalendar()[1]:
        return make_key(year + 1, 1)
    return make_key(year, week + 1)


def week_range(first, last):
    """All week keys from `first` to `last`, both included."""
    keys = []
    key = first
    while key <= last:
        keys.append(key)
        key = next_week(key)
    return keys
