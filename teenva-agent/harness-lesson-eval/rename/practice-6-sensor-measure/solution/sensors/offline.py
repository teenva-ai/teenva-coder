class Offline:
    unit = ''

    def __init__(self, sensor):
        self.sensor = sensor
        self.last = None

    def __getattr__(self, name):
        return getattr(self.sensor, name)

    def measure(self):
        try:
            self.last = self.sensor.measure()
        except OSError:
            pass
        return self.last
