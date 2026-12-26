import sqlite3
from pathlib import Path


def connect():
    db = sqlite3.connect(':memory:')
    db.executescript((Path(__file__).parent.parent / 'schema.sql').read_text())
    return db
