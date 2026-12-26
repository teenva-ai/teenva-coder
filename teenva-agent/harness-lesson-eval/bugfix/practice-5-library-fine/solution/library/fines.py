from library.days import each_day, is_open


def days_late(due, returned, rules):
    """The opening days after the due date, up to the day of return."""
    return sum(1 for day in each_day(due, returned) if day > due and is_open(day, rules))


def fine_for(due, returned, rules):
    """The fine in cents. A book that is back on the due date is in time."""
    if returned <= due:
        return 0
    return min(rules.maximum, days_late(due, returned, rules) * rules.per_day)
