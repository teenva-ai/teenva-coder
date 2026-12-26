from pathlib import Path

from backup.procs import is_running


def describe(lock_path):
    path = Path(lock_path)
    if not path.exists():
        return "idle"
    pid = int(path.read_text())
    return f"running (pid {pid})" if is_running(pid) else f"stopped (pid {pid})"
