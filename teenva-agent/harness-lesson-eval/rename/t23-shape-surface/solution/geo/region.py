class Region:
    def __init__(self, name, area, shape):
        self.name = name
        self.area = area
        self.shape = shape

    def label(self):
        return f'{self.area} {self.name}'

    def density(self, people):
        return people / self.shape.surface()
