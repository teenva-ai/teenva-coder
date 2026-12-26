class Offline:
    unit = ''

    def __init__(self, sensor):
        self.sensor = sensor
        self.last = None

    def __getattr__(self, name):
        return getattr(self.sensor, name)

    def read(self):
        try:
            self.last = self.sensor.read()
        except OSError:
            pass
        return self.last
