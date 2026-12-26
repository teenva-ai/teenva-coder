from lang.visitor import Visitor


class CallStats(Visitor):
    def __init__(self):
        self.counts = {}

    def _count(self, node):
        self.counts[node.func] = self.counts.get(node.func, 0) + 1
        self.generic_visit(node)

    visit_Invocation = _count
