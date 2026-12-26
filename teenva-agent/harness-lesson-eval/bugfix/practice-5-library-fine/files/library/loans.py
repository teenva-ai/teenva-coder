from datetime import timedelta

from library.days import is_open


def due_date(lent, rules, days=21):
    """The day on which a book has to be back. It is moved to the next opening day."""
    due = lent + timedelta(days=days)
    while not is_open(due, rules):
        due += timedelta(days=1)
    return due
