from tictactoe.game import Game


def replay(moves):
    """Play a list of (row, column) moves. 'undo' takes back the last one."""
    game = Game()
    for move in moves:
        if move == 'undo':
            game.undo()
        else:
            game.play(*move)
    return game
