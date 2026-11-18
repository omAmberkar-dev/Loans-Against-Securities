/*
 * How a customer signed their loan agreement on the Customer Onboarding portal (human, 2026-11-17).
 * The signed PDF itself is in SAP DMS, linked in ZFS_LAS_WEB_T015 (D05, its SHA-256 in Comments);
 * SAP has no field for the signing evidence the portal gives with it, so LAS keeps that here, as
 * portal-loan-origin-store.mjs keeps the application's origin:
 *
 *   file     data/portal-agreements.json (gitignored with data/); PORTAL_AGREEMENT_STORE names another
 *   shape    { version: 1, agreements: { "<companyCode>/<srNo>/<version>": { portalId, method,
 *            otpReference, signedAt, ip, userAgent, signer: { name, mobileMasked, emailMasked },
 *            originalSha256, signedSha256, receivedAt } | { portalId, declinedAt, reason, remarks } } }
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

/* { "<agreementId>": evidence } as on disk now. */
export function readAgreementEvidence(file = agreementStoreFile()) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")).agreements || {};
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

/* Adds (or replaces) one agreement's evidence. */
export async function recordAgreementEvidence(agreementId, evidence, file = agreementStoreFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const release = await lock(file);
  try {
    const agreements = { ...readAgreementEvidence(file), [agreementId]: evidence };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ version: STORE_VERSION, agreements }, null, 2));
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
          throw new DomainError(`The portal agreement store could not be saved (${e.code || e.message}).`, 500);
        }
        await pause(100 * attempt);
      }
    }
  } finally {
    release();
  }
}
