class History:
    """Keeps the earlier boards of a game."""

    def __init__(self):
        self._boards = []

    def save(self, board):
        self._boards.append([row.copy() for row in board])

    def restore(self):
        if not self._boards:
            raise IndexError('nothing to undo')
        return self._boards.pop()

    def __len__(self):
        return len(self._boards)
