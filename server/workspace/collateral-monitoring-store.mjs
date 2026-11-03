/*
 * The collateral shortfall monitor's own store (human, 2026-11-03): the one thing LAS keeps
 * outside SAP, because SAP has no table for it yet (docs/COLLATERAL-MONITORING.md proposes one,
 * ZFS_LAS_WEB_T020/T021, as its long-term home). A JSON file on the server:
 *
 *   file     data/collateral-monitoring.json (gitignored); COLLATERAL_MONITOR_STORE names another
 *   shape    { version: 1, events: [...], runs: [...], audit: [...] }, newest first
 *              (services/collateral-monitoring.mjs describes an event and a run)
 *   write    the whole file to a temporary file beside it, flushed, then renamed over it: a reader
 *            (the screen, the CLI) sees the old file or the new one, never half of one. A rename
 *            OneDrive or an antivirus holds for a moment is tried again
 *   read     a missing file is an empty store; one that cannot be parsed is refused (500), never
 *            replaced, so its history is not lost
 *   lock     <file>.lock, created exclusively, holds who runs and since when: one run at a time
 *            across the server and the CLI. One older than staleMs is taken over (a crashed run)
 *
 * Nothing here deletes or rewrites an entry: the monitor only adds to its lists, and updates an
 * open event's current figures beside its history.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const storeFile = () => process.env.COLLATERAL_MONITOR_STORE || path.join(rootDir, "data", "collateral-monitoring.json");
const empty = () => ({ version: STORE_VERSION, events: [], runs: [], audit: [] });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* The store as it is on disk now. */
export function readStore(file = storeFile()) {
  if (!existsSync(file)) return empty();
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new DomainError(`The collateral monitoring store ${file} could not be read (${e.message}). It was left as it is: nothing was overwritten.`, 500);
  }
  return { ...empty(), ...data, events: data.events || [], runs: data.runs || [], audit: data.audit || [] };
}

/* Writes the whole store: temporary file, flushed, renamed over the old one. */
export async function writeStore(data, file = storeFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify({ ...data, version: STORE_VERSION }, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        rmSync(tmp, { force: true });
        throw new DomainError(`The collateral monitoring store could not be saved (${e.code || e.message}).`, 500);
      }
      await pause(100 * attempt);
    }
  }
}

/* The run lock: { release } once held; a DomainError (409) naming the run that holds it. */
export function acquireLock(file = storeFile(), { owner = "", staleMs = 3600000, now = Date.now } = {}) {
  const lock = `${file}.lock`;
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx");
      writeSync(fd, JSON.stringify({ owner, pid: process.pid, at: new Date(now()).toISOString() }));
      closeSync(fd);
      return { release: () => rmSync(lock, { force: true }) };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let held = {};
      try {
        held = JSON.parse(readFileSync(lock, "utf8"));
      } catch {
        // Being written at this moment: taken as held now.
      }
      const since = Date.parse(held.at) || statSync(lock).mtimeMs;
      if (attempt === 0 && now() - since > staleMs) {
        rmSync(lock, { force: true });
        continue;
      }
      throw new DomainError(`A collateral monitoring run is already under way${held.owner ? ` (${held.owner})` : ""}, started ${held.at || "moments ago"}. Wait for it to finish.`, 409);
    }
  }
  throw new DomainError("A collateral monitoring run is already under way. Wait for it to finish.", 409);
}
