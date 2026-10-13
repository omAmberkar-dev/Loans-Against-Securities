/*
 * The SQLite database: opened once per process, schema created on first run, and the
 * workspace created empty (seed.mjs: configuration only, no sample data) on first run.
 *
 * The whole workspace is one JSON document in `workspace`; `sessions` holds sign-ins.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { dataDir } from "../config.mjs";
import { seed } from "./seed.mjs";

mkdirSync(dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(dataDir, "las.sqlite"));
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);",
);
if (!db.prepare("SELECT id FROM workspace WHERE id=1").get())
  db.prepare("INSERT INTO workspace VALUES(1,?)").run(JSON.stringify(seed()));
