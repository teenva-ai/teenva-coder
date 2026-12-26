import json
from pathlib import Path

from lang.visitor import Visitor

LIMITS = json.loads(Path(__file__).with_name('limits.json').read_text())


class _Counter(Visitor):
    def __init__(self):
        self.counts = {}

    def visit(self, node):
        name = type(node).__name__
        self.counts[name] = self.counts.get(name, 0) + 1
        self.generic_visit(node)


def too_complex(tree):
    counter = _Counter()
    counter.visit(tree)
    return any(counter.counts.get(name, 0) > limit for name, limit in LIMITS.items())
