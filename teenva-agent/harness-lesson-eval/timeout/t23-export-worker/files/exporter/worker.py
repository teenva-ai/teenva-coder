from exporter.formats import render
from exporter.settings import worker_settings


class ExportTimeout(Exception):
    pass


def run_until_idle(broker, storage):
    """Handle waiting requests, then return their ids. broker.poll blocks for at most wait_s."""
    settings = worker_settings()
    stream = broker.subscribe(settings["topic"], group=settings["group"], start=settings["start"])
    handled, waited = [], 0
    while waited < settings["limit_s"]:
        records = stream.poll(settings["max_records"], wait_s=settings["poll_s"])
        if not records:
            if handled:
                return handled
            waited += settings["poll_s"]
            continue
        for record in records:
            storage[record["id"]] = render(record["rows"], record["format"])
            handled.append(record["id"])
        stream.commit()
    raise ExportTimeout(f"export worker timed out after {settings['limit_s']}s")
