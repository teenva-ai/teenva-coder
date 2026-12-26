from sensors.base import Sensor


class Thermometer(Sensor):
    unit = 'C'

    def read(self):
        return round(super().read() / 10, 1)


class Scale(Sensor):
    unit = 'g'
