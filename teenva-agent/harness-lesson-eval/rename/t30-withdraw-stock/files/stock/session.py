from stock.undo import opposite


class Session:
    def __init__(self, inventory):
        self.inventory = inventory
        self.steps = []

    def do(self, action, item, amount):
        getattr(self.inventory, action)(item, amount)
        self.steps.append((action, item, amount))

    def undo(self):
        action, item, amount = self.steps.pop()
        reverse = opposite(action)
        if reverse is None:
            return False
        getattr(self.inventory, reverse)(item, amount)
        return True
