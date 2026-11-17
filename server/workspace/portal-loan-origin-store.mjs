/*
 * Where a loan application came from, when a customer applied on the Customer Onboarding portal
 * (human, 2026-11-16). The application itself is SAP's ZFS_LAS_WEB_T001 row (Status 01, in the
 * maker's queue like any other); SAP stamps CreatedBy with the technical user and the row has no
 * field for "Applied through Portal" nor for what the customer wrote, so LAS keeps that here, as
 * collateral-monitoring-store.mjs keeps its own:
 *
 *   file     data/portal-loan-origin.json (gitignored with data/); PORTAL_LOAN_ORIGIN_STORE names another
 *   shape    { version: 1, origins: { "<companyCode>-<SrNo>": { portalId, submittedAt, purpose,
 *            collateral, remarks, requestedAmount, tenureMonths } } }
 *   write    the whole file to a temporary file beside it, flushed, then renamed over it (a rename
 *            OneDrive or an antivirus holds for a moment is tried again), under <file>.lock
 *   read     a missing file is an empty store; one that cannot be parsed is refused, never replaced
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const originFile = () => process.env.PORTAL_LOAN_ORIGIN_STORE || path.join(rootDir, "data", "portal-loan-origin.json");
export const originKey = (companyCode, srNo) => `${String(companyCode ?? "").trim()}-${String(srNo ?? "").trim()}`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* { "<companyCode>-<SrNo>": origin } as on disk now. */
export function readOrigins(file = originFile()) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")).origins || {};
  } catch (e) {
    throw new DomainError(`The portal loan origin store ${file} could not be read (${e.message}). It was left as it is.`, 500);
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
      else if (attempt >= 50) throw new DomainError("The portal loan origin store is busy. Try again.", 503);
      else await pause(100);
    }
  }
}

/* Adds (or replaces) one application's origin. */
export async function recordOrigin(key, origin, file = originFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const release = await lock(file);
  try {
    const origins = { ...readOrigins(file), [key]: origin };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ version: STORE_VERSION, origins }, null, 2));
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
          throw new DomainError(`The portal loan origin store could not be saved (${e.code || e.message}).`, 500);
        }
        await pause(100 * attempt);
      }
    }
  } finally {
    release();
  }
}
