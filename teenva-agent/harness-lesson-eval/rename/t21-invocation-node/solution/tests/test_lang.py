import unittest

from lang.evaluate import Evaluator
from lang.nodes import Invocation
from lang.parser import parse


class LangTest(unittest.TestCase):
    def test_parses_a_call(self):
        tree = parse('max(1, 2)')
        self.assertIsInstance(tree, Invocation)
        self.assertEqual(len(tree.args), 2)

    def test_evaluates(self):
        evaluator = Evaluator({'x': 4}, {'max': max})
        self.assertEqual(evaluator.visit(parse('max(x, 2) + 1')), 5)
