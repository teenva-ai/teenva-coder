import unittest

from sensors.kinds import Scale, Thermometer
from station.logfile import LogFile


class SensorTest(unittest.TestCase):
    def test_values(self):
        self.assertEqual(Thermometer(215).measure(), 21.5)
        self.assertEqual(Scale(3).measure(), 3)

    def test_log(self):
        log = LogFile()
        log.write('a')
        self.assertEqual(log.read(), 'a')
