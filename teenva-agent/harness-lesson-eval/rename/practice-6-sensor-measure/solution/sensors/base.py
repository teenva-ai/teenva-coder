class Sensor:
    unit = ''

    def __init__(self, raw):
        self.raw = raw

    def measure(self):
        return self.raw
