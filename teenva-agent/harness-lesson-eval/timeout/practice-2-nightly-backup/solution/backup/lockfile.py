import os
import time
from pathlib import Path

from backup.procs import is_running


class BackupTimeout(Exception):
    pass


class LockFile:
    def __init__(self, path, limit_s=300, poll_s=10, sleep=time.sleep):
        self.path = Path(path)
        self.limit_s = limit_s
        self.poll_s = poll_s
        self.sleep = sleep

    def __enter__(self):
        waited = 0
        while True:
            try:
                with open(self.path, "x") as handle:
                    handle.write(str(os.getpid()))
                return self
            except FileExistsError:
                if self._left_behind():
                    self.path.unlink(missing_ok=True)
                    continue
                if waited >= self.limit_s:
                    raise BackupTimeout(f"backup timed out after {self.limit_s}s")
            self.sleep(self.poll_s)
            waited += self.poll_s

    def _left_behind(self):
        try:
            return not is_running(int(self.path.read_text()))
        except (ValueError, FileNotFoundError):
            return False

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)
