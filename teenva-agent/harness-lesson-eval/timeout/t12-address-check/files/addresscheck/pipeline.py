import queue
import threading

import settings
from addresscheck.progress import Progress


class CheckTimeout(Exception):
    pass


def check_file(rows, lookup, limit_s=settings.LIMIT_S, workers=settings.WORKERS):
    """Look up every row. Returns (accepted, rejected)."""
    waiting = queue.Queue()
    progress = Progress(len(rows))
    for row in rows:
        waiting.put(row)

    def work():
        while True:
            try:
                row = waiting.get_nowait()
            except queue.Empty:
                return
            if row["country"] not in settings.COUNTRIES:
                progress.reject(row, "country not served")
                continue
            progress.accept(row, lookup(row["street"], row["country"]))

    for _ in range(workers):
        threading.Thread(target=work, daemon=True).start()
    if not progress.wait(limit_s):
        raise CheckTimeout(f"address check timed out after {limit_s}s")
    return progress.accepted, progress.rejected
