from reports.base import Report
from reports.layout import row


class SalesReport(Report):
    """One line for each sale, in the order in which they were added."""

    def __init__(self, title, sales=None):
        super().__init__(title)
        self.sales = list(sales or [])
        for person, amount in self.sales:
            self.count(person, amount)

    def add(self, person, amount):
        self.sales.append((person, amount))
        self.count(person, amount)

    def lines(self):
        return [row(person, amount) for person, amount in self.sales]

    def best_seller(self):
        return max(self.totals, key=self.totals.get) if self.totals else None
