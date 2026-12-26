from payroll.clock import DAY, to_minutes

NIGHT = [(0, 6 * 60), (22 * 60, DAY)]


def worked_hours(start, end):
    return (to_minutes(end) - to_minutes(start)) % DAY / 60


def night_hours(start, end):
    """The hours of a shift between 22:00 and 06:00."""
    first, last = to_minutes(start), to_minutes(end)
    if last < first:
        return night_hours(start, '23:59') + 1 / 60 + night_hours('00:00', end)
    minutes = sum(max(0, min(last, night_end) - max(first, night_start)) for night_start, night_end in NIGHT)
    return minutes / 60
