from lang.nodes import Add, Call, Number


def fold(node):
    if isinstance(node, Call):
        return Call(node.func, [fold(arg) for arg in node.args])
    if isinstance(node, Add):
        left, right = fold(node.left), fold(node.right)
        if isinstance(left, Number) and isinstance(right, Number):
            return Number(left.value + right.value)
        return Add(left, right)
    return node
