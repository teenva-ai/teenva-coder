import time

from lab.settings import POLL_SECONDS, RESULT_NAME, WAIT_SECONDS


def wait_for_result(folder, sample, clock=time.monotonic, sleep=time.sleep):
    """Return the text of the result file for a sample."""
    end = clock() + WAIT_SECONDS
    path = folder / RESULT_NAME.format(sample=sample)
    while clock() < end:
        if path.exists() and path.stat().st_size > 0:
            return path.read_text()
        sleep(POLL_SECONDS)
    raise TimeoutError(f"result for {sample} timed out")
