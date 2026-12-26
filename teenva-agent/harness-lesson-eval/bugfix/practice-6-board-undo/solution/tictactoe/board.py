SIZE = 3
EMPTY = '.'


def new_board():
    return [[EMPTY] * SIZE for _ in range(SIZE)]


def lines_of(board):
    """All rows, columns and diagonals."""
    columns = [list(column) for column in zip(*board)]
    diagonals = [[board[i][i] for i in range(SIZE)], [board[i][SIZE - 1 - i] for i in range(SIZE)]]
    return [*board, *columns, *diagonals]


def winner(board):
    for line in lines_of(board):
        if line[0] != EMPTY and len(set(line)) == 1:
            return line[0]
    return None
