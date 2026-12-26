from shapes import Rectangle


class Framed(Rectangle):
    name = 'framed'

    def __init__(self, width, height, frame):
        super().__init__(width, height)
        self.frame = frame

    def surface(self):
        return super().surface() + 2 * self.frame * (self.width + self.height + 2 * self.frame)
