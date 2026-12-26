class Shape:
    name = 'shape'

    def area(self):
        raise NotImplementedError

    def is_larger_than(self, other):
        return self.area() > other.area()
