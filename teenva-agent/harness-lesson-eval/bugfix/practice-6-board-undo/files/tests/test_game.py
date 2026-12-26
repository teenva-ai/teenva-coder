import unittest

from tictactoe.board import winner
from tictactoe.game import Game
from tictactoe.replay import replay


class GameTest(unittest.TestCase):
    def test_new_game(self):
        self.assertEqual(Game().render(), '...\n...\n...')
        self.assertEqual(Game().player, 'X')

    def test_winner(self):
        self.assertEqual(winner([list('XO.'), list('XO.'), list('X..')]), 'X')
        self.assertEqual(winner([list('O.X'), list('XOX'), list('..O')]), 'O')
        self.assertIsNone(winner([list('XO.'), list('...'), list('...')]))

    def test_taken(self):
        with self.assertRaises(ValueError):
            replay([(1, 1), (1, 1)])

    def test_nothing_to_undo(self):
        with self.assertRaises(IndexError):
            Game().undo()

    def test_players_take_turns(self):
        self.assertEqual(replay([(0, 0), (1, 1)]).player, 'X')
        self.assertEqual(replay([(0, 0), 'undo']).player, 'X')
