from sensors.base import Sensor


class Thermometer(Sensor):
    unit = 'C'

    def measure(self):
        return round(super().measure() / 10, 1)


class Scale(Sensor):
    unit = 'g'
