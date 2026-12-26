from lang.visitor import Visitor


class Printer(Visitor):
    def visit_Number(self, node):
        return str(node.value)

    def visit_Name(self, node):
        return node.id

    def visit_Add(self, node):
        return f'{self.visit(node.left)} + {self.visit(node.right)}'

    def visit_Invocation(self, node):
        return f"{node.func}({', '.join(self.visit(arg) for arg in node.args)})"
