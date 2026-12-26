import unittest

from geo.region import Region
from shapes import Circle, Rectangle, Square


class ShapeTest(unittest.TestCase):
    def test_sizes(self):
        self.assertEqual(Rectangle(2, 3).surface(), 6)
        self.assertEqual(Circle(1).surface(), 3.14)
        self.assertTrue(Square(3).is_larger_than(Rectangle(2, 3)))

    def test_label(self):
        self.assertEqual(Region('Mitte', 101, None).label(), '101 Mitte')
