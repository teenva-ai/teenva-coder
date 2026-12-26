class Basket:
    def __init__(self):
        self.items = []

    def put(self, item):
        self.items.append(item)

    def remove(self, item):
        self.items.remove(item)
