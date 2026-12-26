import unittest

from importer.locks import LockTimeout, TableLocks
from importer.nightly import run


class Store:
    def __init__(self):
        self.rows, self.etags = {}, {}

    def upsert(self, supplier, rows):
        self.rows.setdefault(supplier, []).extend(rows)

    def flush(self):
        pass

    def forget(self, supplier):
        pass

    def last_etag(self, supplier):
        return self.etags.get(supplier)

    def save_etag(self, supplier, etag):
        self.etags[supplier] = etag


class Feeds:
    def fetch(self, supplier):
        return {"etag": supplier + "-1", "rows": [{"sku": n} for n in range(120)]}


class NightlyTest(unittest.TestCase):
    def test_imports_every_supplier(self):
        written = run(Feeds(), Store())
        self.assertEqual(set(written.values()), {120})
        self.assertEqual(len(written), 4)

    def test_second_owner_waits_then_gives_up(self):
        locks = TableLocks(sleep=lambda s: None)
        locks.acquire("stock", "a", 1)
        with self.assertRaises(LockTimeout):
            locks.acquire("stock", "b", 1)
