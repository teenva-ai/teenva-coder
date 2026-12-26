class Counter:
    def __init__(self, events=('user_registered', 'user_removed')):
        self.counts = dict.fromkeys(events, 0)
        for event in events:
            setattr(self, f'on_{event}', self._counter(event))

    def _counter(self, event):
        def count(**data):
            self.counts[event] += 1
        return count

    def active(self):
        created, removed = self.counts.values()
        return created - removed
