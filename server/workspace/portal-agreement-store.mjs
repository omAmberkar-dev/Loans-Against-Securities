/*
 * What LAS Central keeps beside SAP for the agreements it exchanges with the Customer Onboarding portal
 * (contract v2: docs/LAS-AGREEMENT-INTEGRATION.md of the portal). The PDFs themselves are in SAP DMS, linked
 * in ZFS_LAS_WEB_T015; SAP has no field for the rest, so it is kept here:
 *
 *   file     data/portal-agreements.json (gitignored with data/); PORTAL_AGREEMENT_STORE names another
 *   shape    { version: 1,
 *              agreements: { "<agreementId>": signing evidence the portal gave },
 *              events:     { "<event_id>": { digest, type, agreementId, at } }   the inbound ledger (replay control)
 *              otpProofs:  { "<otp_proof_id>": "<agreementId>" }                 a proof is used once
 *              notices:    [ { event_id, agreementId, body, state, attempts, nextAt, ... } ]  "agreement sent" notices
 *              renewals:   { "<agreementId>": { state, requestedAt, note, withdrawnAt } } a person's task, not an action }
 *   write    the whole file to a temporary file beside it, flushed, then renamed over it, under <file>.lock
 *   read     a missing file is an empty store; one that cannot be parsed is refused, never replaced
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const agreementStoreFile = () => process.env.PORTAL_AGREEMENT_STORE || path.join(rootDir, "data", "portal-agreements.json");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const EMPTY = () => ({ version: STORE_VERSION, agreements: {}, events: {}, otpProofs: {}, notices: [], renewals: {} });

/* The whole store as on disk now. */
export function readStore(file = agreementStoreFile()) {
  if (!existsSync(file)) return EMPTY();
  try {
    return { ...EMPTY(), ...JSON.parse(readFileSync(file, "utf8")) };
  } catch (e) {
    throw new DomainError(`The portal agreement store ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}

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
      else if (attempt >= 50) throw new DomainError("The portal agreement store is busy. Try again.", 503);
      else await pause(100);
    }
  }
}

/* { "<agreementId>": evidence } as on disk now. */
export const readAgreementEvidence = (file = agreementStoreFile()) => readStore(file).agreements;

/* Adds (or replaces) one agreement's evidence. */
export const recordAgreementEvidence = (agreementId, evidence, file = agreementStoreFile()) =>
  updateStore((st) => {
    st.agreements[agreementId] = evidence;
  }, file);

/* Changes the store under its lock, in one write: `change(store)` edits it in place (or returns a value
   that is handed back). Nothing is written when it throws. */
export async function updateStore(change, file = agreementStoreFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const release = await lock(file);
  try {
    const store = readStore(file);
    const out = change(store);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ ...store, version: STORE_VERSION }, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(tmp, file);
        return out;
      } catch (e) {
        if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
          rmSync(tmp, { force: true });
          throw new DomainError(`The portal agreement store could not be saved (${e.code || e.message}).`, 500);
        }
        await pause(100 * attempt);
      }
    }
  } finally {
    release();
  }
}
