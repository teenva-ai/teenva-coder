from lang.visitor import Visitor


class Evaluator(Visitor):
    def __init__(self, names, functions):
        self.names = names
        self.functions = functions

    def visit_Number(self, node):
        return node.value

    def visit_Name(self, node):
        return self.names[node.id]

    def visit_Add(self, node):
        return self.visit(node.left) + self.visit(node.right)

    def visit_Invocation(self, node):
        return self.functions[node.func](*[self.visit(arg) for arg in node.args])
