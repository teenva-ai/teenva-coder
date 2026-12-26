class Node:
    fields = ()

    def __init__(self, *values):
        for name, value in zip(self.fields, values):
            setattr(self, name, value)


class Number(Node):
    fields = ('value',)


class Name(Node):
    fields = ('id',)


class Add(Node):
    fields = ('left', 'right')


class Invocation(Node):
    fields = ('func', 'args')
