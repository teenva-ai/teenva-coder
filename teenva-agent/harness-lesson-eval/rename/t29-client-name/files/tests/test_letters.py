import unittest

from mailer.letters import letter
from tests.test_context import ANN


class LetterTest(unittest.TestCase):
    def test_moved(self):
        mail = letter('moved', ANN)
        self.assertEqual(mail['to'], 'ann@example.com')
        self.assertIn('opens in Bonn', mail['body'])
