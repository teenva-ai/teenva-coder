from datetime import date
from typing import NamedTuple


class Payment(NamedTuple):
    day: date
    name: str
    amount: int


def parse_statement(text):
    """Read `date;name;amount` lines. A statement always contains all payments of the days it covers.

    Two payments can look exactly the same, for example two bus tickets on one day.
    """
    payments = []
    for line in text.splitlines():
        if line.strip():
            day, name, amount = (part.strip() for part in line.split(';'))
            payments.append(Payment(date.fromisoformat(day), name, int(amount)))
    return payments
