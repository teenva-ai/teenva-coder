def week_key(day):
    """The ISO week of a date, such as '2024-W07'. Weeks start on Monday."""
    year, week, _ = day.isocalendar()
    return make_key(year, week)


def split_key(key):
    year, week = key.split('-W')
    return int(year), int(week)


def make_key(year, week):
    return f'{year}-W{week:02d}'
