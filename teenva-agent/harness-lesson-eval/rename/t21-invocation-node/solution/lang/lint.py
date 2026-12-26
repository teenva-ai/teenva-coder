from lang.visitor import Visitor


class UnknownFunctions(Visitor):
    def __init__(self, known):
        self.known = known
        self.problems = []

    def visit_Invocation(self, node):
        if node.func not in self.known:
            self.problems.append(f'unknown function {node.func}')
        self.generic_visit(node)


def lint(tree, known):
    checker = UnknownFunctions(known)
    checker.visit(tree)
    return checker.problems
