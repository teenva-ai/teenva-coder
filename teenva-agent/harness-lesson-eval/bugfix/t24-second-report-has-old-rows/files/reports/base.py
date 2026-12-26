from reports.layout import underline


class Report:
    """Collects amounts by name and shows them with a total."""

    totals = {}

    def __init__(self, title):
        self.title = title

    def count(self, name, amount):
        self.totals[name] = self.totals.get(name, 0) + amount

    def lines(self):
        raise NotImplementedError

    def footer(self):
        return [f"Total: {sum(self.totals.values())}"]

    def render(self):
        return '\n'.join([*underline(self.title), *self.lines(), *self.footer()])
