from shapes.base import Shape


class Rectangle(Shape):
    name = 'rectangle'

    def __init__(self, width, height):
        self.width = width
        self.height = height

    def surface(self):
        return self.width * self.height


class Square(Rectangle):
    name = 'square'

    def __init__(self, side):
        super().__init__(side, side)


class Circle(Shape):
    name = 'circle'

    def __init__(self, radius):
        self.radius = radius

    def surface(self):
        return round(3.14159 * self.radius ** 2, 2)
