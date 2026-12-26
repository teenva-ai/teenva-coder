from geo.region import Region
from plugins.framed import Framed
from reports.largest import largest
from reports.measure import measure
from shapes import Circle, Rectangle, Shape, Square

assert Rectangle(2, 3).surface() == 6 and Circle(1).surface() == 3.14
for kind in (Shape, Rectangle, Circle, Framed):
    assert not hasattr(kind, 'area'), kind
framed = Framed(2, 3, 1)
assert framed.surface() == 20
assert framed.is_larger_than(Square(4)) and not Square(4).is_larger_than(framed)
assert largest([Square(2), framed, Circle(1)]) is framed
assert measure(Square(4)) == {'name': 'square', 'area': 16}, measure(Square(4))
region = Region('Mitte', 101, Square(2))
assert region.area == 101 and region.label() == '101 Mitte' and region.density(8) == 2
