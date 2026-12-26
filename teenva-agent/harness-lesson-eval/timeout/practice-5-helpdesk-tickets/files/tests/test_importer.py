import unittest

from helpdesk.importer import import_tickets


class ImporterTest(unittest.TestCase):
    def test_reads_until_there_is_no_more(self):
        pages = [{"tickets": [{"id": 1}], "more": True}, {"tickets": [{"id": 2}], "more": False}]
        saved = []
        self.assertEqual(import_tickets("acme", lambda path: pages.pop(0), saved.append, lambda: 0), 2)
        self.assertEqual(saved, [{"id": 1}, {"id": 2}])
