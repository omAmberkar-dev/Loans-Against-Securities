/*
 * The portal outbox's store (human, 2026-11-16: "real time or reliable synchronization"): the
 * Notification Center pushes the Customer Onboarding portal did not take yet (it was down, or did
 * not answer), kept until they go (integrations/portal-outbox.mjs). Kept as
 * collateral-monitoring-store.mjs keeps its own:
 *
 *   file     data/portal-outbox.json (gitignored with data/); PORTAL_OUTBOX_STORE names another
 *   shape    { version: 1, items: [{ source_key, body, queuedAt, attempts, nextAt, lastError }] },
 *            one per source_key (the portal's own dedupe key, so a retry is never a second notice)
 *   write    the whole file to a temporary file beside it, flushed, then renamed over it (a rename
 *            OneDrive or an antivirus holds for a moment is tried again), under <file>.lock
 *   read     a missing file is an empty outbox; one that cannot be parsed is refused, never replaced
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const outboxFile = () => process.env.PORTAL_OUTBOX_STORE || path.join(rootDir, "data", "portal-outbox.json");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* The items waiting, as on disk now. */
export function readOutbox(file = outboxFile()) {
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8")).items || [];
  } catch (e) {
    throw new DomainError(`The portal outbox ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}

/* The lock, waited for a little (two saves at once queue); one older than a minute is a crashed save's. */
async function lock(file) {
  const held = `${file}.lock`;
  for (let attempt = 1; ; attempt++) {
    try {
      closeSync(openSync(held, "wx"));
      return () => rmSync(held, { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let since = Date.now();
      try {
        since = statSync(held).mtimeMs;
      } catch {
        // Released meanwhile.
      }
      if (Date.now() - since > 60000) rmSync(held, { force: true });
      else if (attempt >= 50) throw new DomainError("The portal outbox is busy. Try again.", 503);
      else await pause(100);
    }
  }
}

/* Changes the items under the lock: `change(items)` returns the new list, written whole. */
export async function updateOutbox(change, file = outboxFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const release = await lock(file);
  try {
    const items = change(readOutbox(file));
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ version: STORE_VERSION, items }, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(tmp, file);
        return items;
      } catch (e) {
        if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
          rmSync(tmp, { force: true });
          throw new DomainError(`The portal outbox could not be saved (${e.code || e.message}).`, 500);
        }
        await pause(100 * attempt);
      }
    }
  } finally {
    release();
  }
}
