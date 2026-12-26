from reports.base import Report
from reports.layout import row


class HoursReport(Report):
    """One line for each project, with the hours added up."""

    def add(self, project, hours):
        self.count(project, hours)

    def lines(self):
        return [row(project, f'{hours} h') for project, hours in sorted(self.totals.items())]
