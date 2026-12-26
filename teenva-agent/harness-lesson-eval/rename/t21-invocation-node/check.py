from lang import nodes, optimize
from lang.evaluate import Evaluator
from lang.lint import lint
from lang.parser import parse
from lang.profiler import CallStats

assert isinstance(parse('f(1)'), nodes.Invocation)
assert not hasattr(nodes, 'Call')
tree = parse('max(x, min(2, 3)) + 1')
assert Evaluator({'x': 4}, {'max': max, 'min': min}).visit(tree) == 5
assert lint(tree, {'max'}) == ['unknown function min']
assert lint(tree, {'max', 'min'}) == []
stats = CallStats()
stats.visit(tree)
assert stats.counts == {'max': 1, 'min': 1}, stats.counts
folded = optimize.fold(parse('f(1 + 2)'))
assert folded.args[0].value == 3
from lang.limits import too_complex
from lang.printer import Printer

assert Printer().visit(parse('max(x,min(2,3))+1')) == 'max(x, min(2, 3)) + 1'
assert too_complex(parse('a(b(c(1)))')) and not too_complex(parse('a(b(1))'))
