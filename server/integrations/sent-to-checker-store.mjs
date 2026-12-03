/*
 * The file that keeps the applications the maker has sent to the checker (services/sent-to-checker.mjs), on the LAS server:
 * data/sent-to-checker.json (SENT_TO_CHECKER_STORE names another), { [applicationId]: { by, at } }. Written whole to a
 * temporary file and renamed over the old one, as the table layouts are. Gitignored with data/.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir, sapSentToChecker } from "../config.mjs";
import { sapService } from "./sap/customer.mjs";
import { readSentIdsFromSap, writeSentToSap } from "./sap/sent-to-checker.mjs";
import { DomainError } from "../services/errors.mjs";

const storeFile = () => process.env.SENT_TO_CHECKER_STORE || path.join(rootDir, "data", "sent-to-checker.json");

export function readSent(file = storeFile()) {
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (e) {
    throw new DomainError(`The applications sent to the checker could not be read (${e.message}). Nothing was overwritten.`, 500);
  }
}

function writeSent(data, file = storeFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(data));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      // OneDrive or an antivirus may hold the file a moment.
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        rmSync(tmp, { force: true });
        throw new DomainError(`The application's send to the checker could not be saved (${e.code || e.message}).`, 500);
      }
    }
  }
}

/* The ids sent and not yet decided. */
export async function readSentIds() {
  // With LAS_SAP_SENT_TO_CHECKER=on (and LAS_SAP_STORES=on) the send is on the application row in SAP (sap/sent-to-checker.mjs), else the file.
  if (sapSentToChecker()) return readSentIdsFromSap(sapService("lasSanction"));
  return Object.keys(readSent());
}

/* Records (sent true) or clears (sent false) one application's send. */
export async function writeSentId(id, by, sent) {
  if (sapSentToChecker()) return writeSentToSap(sapService("lasSanction"), id, by, sent);
  const data = readSent();
  if (sent) data[id] = { by, at: new Date().toISOString() };
  else delete data[id];
  writeSent(data);
}

/* The store the server registers (services/sent-to-checker.mjs). */
export const sentToCheckerFileStore = { read: readSentIds, write: writeSentId };
