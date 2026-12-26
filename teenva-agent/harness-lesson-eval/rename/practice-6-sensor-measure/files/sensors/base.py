class Sensor:
    unit = ''

    def __init__(self, raw):
        self.raw = raw

    def read(self):
        return self.raw
