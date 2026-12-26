import unittest

from exporter.formats import render
from exporter.worker import ExportTimeout, run_until_idle


class Stream:
    def __init__(self, records):
        self.records = records

    def poll(self, limit, wait_s):
        taken, self.records = self.records[:limit], self.records[limit:]
        return taken

    def commit(self):
        pass


class Broker:
    def __init__(self, records):
        self.records = records

    def subscribe(self, topic, group, start):
        return Stream(self.records)


class WorkerTest(unittest.TestCase):
    def test_handles_what_arrives(self):
        storage = {}
        broker = Broker([{"id": "e1", "format": "json", "rows": [{"a": 1}]}])
        self.assertEqual(run_until_idle(broker, storage), ["e1"])
        self.assertEqual(storage["e1"], '[{"a": 1}]')

    def test_stops_when_nothing_arrives(self):
        with self.assertRaises(ExportTimeout):
            run_until_idle(Broker([]), {})

    def test_csv(self):
        self.assertEqual(render([{"b": 2, "a": 1}], "csv"), "a,b\n1,2\n")
