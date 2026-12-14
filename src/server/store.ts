import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { InputError, RowSchema, type Row, type Book } from "../ledger/model";

export function checkRevision(current: number, expected: number) {
  if (current !== expected)
    throw new InputError("다른 창에서 가계부를 변경했습니다. 새로고침 후 다시 시도하세요.", 409);
}

// Use the same file and schema as Hayase 0.1. Never hold a lock while calling the LLM.
function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const folder = process.env.HAYASE_DIR || "data";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "ledger.sqlite3"));
  try {
    db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS books(name TEXT PRIMARY KEY, rev INTEGER, payload TEXT)",
    );
    return fn(db);
  } finally {
    db.close();
  }
}
const savedBook = z.object({ rev: z.int(), payload: z.string() });
const savedRows = z.array(RowSchema);
export function load(book: Book): { revision: number; rows: Row[] } {
  return withDb((db) => {
    const value = db.prepare("SELECT rev,payload FROM books WHERE name=?").get(book);
    if (!value) return { revision: 0, rows: [] };
    const { rev, payload } = savedBook.parse(value);
    return { revision: rev, rows: savedRows.parse(JSON.parse(payload)) };
  });
}
export function save(book: Book, revision: number, rows: Row[]) {
  const payload = JSON.stringify(savedRows.parse(rows));
  return withDb((db) => {
    // Both the initial insert and every subsequent compare-and-swap are atomic.
    const result =
      revision === 0
        ? db.prepare("INSERT OR IGNORE INTO books(name,rev,payload) VALUES(?,1,?)").run(book, payload)
        : db
            .prepare("UPDATE books SET rev=rev+1,payload=? WHERE name=? AND rev=?")
            .run(payload, book, revision);
    checkRevision(Number(result.changes), 1);
    return revision + 1;
  });
}
