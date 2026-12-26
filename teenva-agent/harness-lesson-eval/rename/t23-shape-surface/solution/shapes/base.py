class Shape:
    name = 'shape'

    def surface(self):
        raise NotImplementedError

    def is_larger_than(self, other):
        return self.surface() > other.surface()
