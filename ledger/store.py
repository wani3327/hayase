"""One local ledger plus an isolated example. Optimistic concurrency across tabs."""
import json
import os
import sqlite3
from contextlib import closing
from dataclasses import asdict
from pathlib import Path

from .model import Row


class Conflict(Exception):
    pass


def connect():
    folder = Path(os.getenv("HAYASE_DIR", "data"))
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "ledger.sqlite3")
    db.execute("CREATE TABLE IF NOT EXISTS books(name TEXT PRIMARY KEY, rev INTEGER, payload TEXT)")
    return db


def load(book):
    with closing(connect()) as db:
        record = db.execute("SELECT rev,payload FROM books WHERE name=?", (book,)).fetchone()
    if not record:
        return 0, []
    return record[0], [Row(**r) for r in json.loads(record[1])]


def save(book, rev, rows):
    payload = json.dumps([asdict(row) for row in rows], ensure_ascii=False)
    with closing(connect()) as db, db:
        db.execute("INSERT OR IGNORE INTO books VALUES(?,0,'[]')", (book,))
        changed = db.execute("UPDATE books SET rev=rev+1,payload=? WHERE name=? AND rev=?",
                             (payload, book, rev)).rowcount
        if not changed:
            raise Conflict
    return rev + 1
