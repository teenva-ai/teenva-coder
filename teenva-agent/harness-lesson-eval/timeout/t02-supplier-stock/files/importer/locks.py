import time


class LockTimeout(Exception):
    pass


class TableLocks:
    def __init__(self, sleep=time.sleep):
        self._held = {}
        self._sleep = sleep

    def acquire(self, table, owner, wait_s):
        waited = 0.0
        while table in self._held:
            if waited >= wait_s:
                raise LockTimeout(f"{owner}: import timed out after {wait_s}s")
            self._sleep(0.5)
            waited += 0.5
        self._held[table] = owner

    def release(self, table, owner):
        if self._held.get(table) == owner:
            del self._held[table]

    def holder(self, table):
        return self._held.get(table)
