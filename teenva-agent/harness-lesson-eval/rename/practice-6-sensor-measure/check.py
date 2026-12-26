from sensors.kinds import Scale, Thermometer
from sensors.offline import Offline
from station.average import average
from station.logfile import LogFile
from station.poll import poll

assert Thermometer(215).measure() == 21.5
assert not hasattr(Thermometer(1), 'read') and not hasattr(Offline(Scale(1)), 'read')
assert poll({'room': Thermometer(215), 'tea': Scale(80)}, LogFile()) == 'room: 21.5 C\ntea: 80 g'
assert average([Scale(2), Scale(4)]) == 3


class Broken(Scale):
    def measure(self):
        if self.raw is None:
            raise OSError
        return self.raw


sensor = Broken(7)
offline = Offline(sensor)
assert offline.measure() == 7
sensor.raw = None
assert offline.measure() == 7
