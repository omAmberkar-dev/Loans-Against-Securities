/*
 * Reading and writing the workspace document. Every change goes through
 * `inTransaction`, which serialises writers with BEGIN IMMEDIATE and rolls the whole
 * change back if the business command throws.
 */
import { db } from "./connection.mjs";

export const readWorkspace = () =>
  JSON.parse(db.prepare("SELECT state FROM workspace WHERE id=1").get().state);

const saveWorkspace = (s) =>
  db.prepare("UPDATE workspace SET state=? WHERE id=1").run(JSON.stringify(s));

/* A ROLLBACK can itself fail — SQLite auto-rolls back on SQLITE_FULL or SQLITE_BUSY, so
   the statement then finds no transaction open. That must never replace the error that
   caused the rollback, nor skip the orphan record that follows it. */
function rollbackQuietly() {
  try {
    db.exec("ROLLBACK");
  } catch (rollbackError) {
    console.error( 
      "ROLLBACK failed (SQLite may have rolled back already):",
      rollbackError?.message || String(rollbackError),
    );
  }
}

/**
 * Runs `change(state)` against a fresh read of the workspace inside one write
 * transaction, saves the state it leaves and returns what `change` returned. On any
 * error nothing is saved. `onFailure(error)` runs before the rollback, for work that
 * must happen first whatever the rollback does (see the command controller).
 */
export function inTransaction(change, onFailure) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const s = readWorkspace();
    const result = change(s);
    saveWorkspace(s);
    db.exec("COMMIT");
    return result;
  } catch (e) {
    onFailure?.(e);
    rollbackQuietly();
    throw e;
  }
}
