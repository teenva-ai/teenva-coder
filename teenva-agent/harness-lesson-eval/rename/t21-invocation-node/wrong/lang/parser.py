import re

from lang import nodes


def parse(text):
    tokens = re.findall(r'\d+|\w+|[+(),]', text)
    node = _sum(tokens)
    if tokens:
        raise SyntaxError(f'unexpected {tokens[0]}')
    return node


def _sum(tokens):
    node = _atom(tokens)
    while tokens and tokens[0] == '+':
        tokens.pop(0)
        node = nodes.Add(node, _atom(tokens))
    return node


def _atom(tokens):
    token = tokens.pop(0)
    if token.isdigit():
        return nodes.Number(int(token))
    if tokens and tokens[0] == '(':
        tokens.pop(0)
        args = []
        while tokens[0] != ')':
            args.append(_sum(tokens))
            if tokens[0] == ',':
                tokens.pop(0)
        tokens.pop(0)
        return nodes.Invocation(token, args)
    return nodes.Name(token)
