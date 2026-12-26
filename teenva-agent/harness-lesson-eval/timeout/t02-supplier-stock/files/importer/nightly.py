import json
from pathlib import Path

from importer.locks import TableLocks
from importer.session import ImportSession

SETTINGS = json.loads((Path(__file__).parent.parent / "settings.json").read_text())


def run(feeds, store, locks=None, settings=SETTINGS):
    """Import every supplier in turn. Returns the number of rows written per supplier."""
    locks = locks or TableLocks()
    written = {}
    for supplier in settings["suppliers"]:
        session = ImportSession(supplier, store, locks, settings["lock_wait_s"], settings["chunk_rows"])
        feed = feeds.fetch(supplier)
        for row in feed["rows"]:
            session.add(row)
        if feed["etag"] == store.last_etag(supplier):
            session.discard()
            written[supplier] = 0
            continue
        written[supplier] = session.commit()
        store.save_etag(supplier, feed["etag"])
    return written
