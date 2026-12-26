from tictactoe.board import EMPTY, new_board, winner
from tictactoe.history import History


class Game:
    def __init__(self):
        self.board = new_board()
        self.history = History()

    @property
    def player(self):
        return 'XO'[len(self.history) % 2]

    def play(self, row, column):
        if winner(self.board):
            raise ValueError('the game is over')
        if self.board[row][column] != EMPTY:
            raise ValueError('this field is taken')
        player = self.player
        self.history.save(self.board)
        self.board[row][column] = player

    def undo(self):
        self.board = self.history.restore()

    def render(self):
        return '\n'.join(''.join(row) for row in self.board)
