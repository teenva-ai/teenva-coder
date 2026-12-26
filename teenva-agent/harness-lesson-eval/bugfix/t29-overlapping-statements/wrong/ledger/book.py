from ledger.parse import parse_statement


class Book:
    """All payments of one account."""

    def __init__(self, opening=0):
        self.payments = []
        self.balance = opening

    def import_statement(self, text):
        """Add the payments of a statement and return how many were added."""
        payments = []
        for payment in parse_statement(text):
            if payment not in self.payments:
                payments.append(payment)
                self.payments.append(payment)
        self.payments.sort(key=lambda payment: payment.day)
        self.balance += sum(payment.amount for payment in payments)
        return len(payments)

    def between(self, first, last):
        return [payment for payment in self.payments if first <= payment.day <= last]
