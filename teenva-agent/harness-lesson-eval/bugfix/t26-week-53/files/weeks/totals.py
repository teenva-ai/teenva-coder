from weeks.keys import week_key
from weeks.steps import week_range


def weekly_totals(entries, first_day, last_day):
    """Add up (date, amount) entries by week. Weeks without entries are 0."""
    totals = dict.fromkeys(week_range(week_key(first_day), week_key(last_day)), 0)
    for day, amount in entries:
        key = week_key(day)
        if key in totals:
            totals[key] += amount
    return totals
