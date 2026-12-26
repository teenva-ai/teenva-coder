import shutil
import time
from pathlib import Path

from backup.lockfile import LockFile


def run_backup(source, target, lock_path, sleep=time.sleep):
    """Copy every file of source to target. Returns the number of files."""
    copied = 0
    with LockFile(lock_path, sleep=sleep):
        for path in sorted(Path(source).rglob("*")):
            if path.is_file():
                to = Path(target) / path.relative_to(source)
                to.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, to)
                copied += 1
    return copied
