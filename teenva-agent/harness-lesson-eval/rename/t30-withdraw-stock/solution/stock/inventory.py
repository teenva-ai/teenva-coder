class Inventory:
    def __init__(self):
        self.counts = {}
        self.watchers = []

    def watch(self, watcher):
        self.watchers.append(watcher)

    def unwatch(self, watcher):
        self.watchers.remove(watcher)

    def add(self, item, amount):
        self._change(item, amount)

    def withdraw(self, item, amount):
        if self.counts.get(item, 0) < amount:
            raise ValueError(f'not enough {item}')
        self._change(item, -amount)

    def _change(self, item, amount):
        self.counts[item] = self.counts.get(item, 0) + amount
        for watcher in self.watchers:
            watcher(item, self.counts[item])
