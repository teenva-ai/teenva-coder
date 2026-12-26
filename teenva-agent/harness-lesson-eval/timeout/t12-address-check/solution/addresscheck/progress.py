import threading


class Progress:
    """Counts rows that are still being worked on."""

    def __init__(self, total):
        self._open = total
        self._changed = threading.Condition()
        self.accepted = []
        self.rejected = []

    def accept(self, row, position):
        with self._changed:
            self.accepted.append({**row, "position": position})
            self._open -= 1
            self._changed.notify_all()

    def reject(self, row, reason):
        with self._changed:
            self.rejected.append({**row, "reason": reason})
            self._open -= 1
            self._changed.notify_all()

    def wait(self, limit_s):
        with self._changed:
            return self._changed.wait_for(lambda: self._open <= 0, timeout=limit_s)
