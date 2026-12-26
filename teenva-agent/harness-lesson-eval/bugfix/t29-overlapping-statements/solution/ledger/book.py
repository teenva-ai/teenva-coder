from collections import Counter

from ledger.parse import parse_statement


class Book:
    """All payments of one account."""

    def __init__(self, opening=0):
        self.payments = []
        self.balance = opening

    def import_statement(self, text):
        """Add the payments of a statement and return how many were added."""
        known = Counter(self.payments)
        payments = []
        for payment in parse_statement(text):
            if known[payment] > 0:
                known[payment] -= 1
            else:
                payments.append(payment)
        self.payments.extend(payments)
        self.payments.sort(key=lambda payment: payment.day)
        self.balance += sum(payment.amount for payment in payments)
        return len(payments)

    def between(self, first, last):
        return [payment for payment in self.payments if first <= payment.day <= last]
