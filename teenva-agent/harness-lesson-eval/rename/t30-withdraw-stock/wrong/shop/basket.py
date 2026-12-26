class Basket:
    def __init__(self):
        self.items = []

    def put(self, item):
        self.items.append(item)

    def withdraw(self, item):
        self.items.remove(item)
