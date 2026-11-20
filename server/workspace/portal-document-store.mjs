/*
 * The Customer Onboarding portal's documents, as the portal pushes them (human, 2026-11-20; the portal's
 * LAS-DOCUMENT-PUSH.md): the files of a portal application, held here from the push until the checker's
 * Approve stores them in SAP DMS and T017 (integrations/portal-customer.mjs storeApplicationDocuments), which
 * then empties the application's entry. Nothing is read from or written to blob storage. Kept as
 * portal-outbox-store.mjs keeps its own file, one directory per application:
 *
 *   dir      data/portal-documents/ (gitignored with data/); PORTAL_DOCUMENT_STORE names another. Deployed,
 *            point it at storage that outlives a restart (an Azure Files mount), or the held files are lost.
 *   layout   <dir>/<application id>/index.json   { version: 1, round, documents: [{ id, type, doc_type,
 *                                                  original_name, size, file }] }
 *            <dir>/<application id>/<file>.bin   the bytes of one document
 *   write    each file to a temporary file beside it, flushed, then renamed over it (a rename OneDrive or an
 *            antivirus holds for a moment is tried again), under <application dir>.lock. The bytes go first and
 *            index.json last: the index is the commit, so a write that stops half way leaves the held set as it
 *            was (an orphaned .bin is swept by the next write).
 *   read     a missing entry is an empty one; an index that cannot be parsed is refused, never replaced
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const documentDir = () => process.env.PORTAL_DOCUMENT_STORE || path.join(rootDir, "data", "portal-documents");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const appId = (id) => {
  const n = String(id ?? "").trim();
  if (!/^\d{1,10}$/.test(n)) throw new DomainError("A portal application id is a number.", 400);
  return n;
};
const appDir = (id, root = documentDir()) => path.join(root, appId(id));
/* A file name from the document's id: the id is the portal's, so it never names a path itself. */
const fileOf = (docId) => `${Array.from(new TextEncoder().encode(String(docId)), (b) => b.toString(16).padStart(2, "0")).join("")}.bin`;

/* The application's held entry: { round, documents: [{ id, type, doc_type, original_name, size, file }] }. */
export function readHeld(id, root) {
  const index = path.join(appDir(id, root), "index.json");
  if (!existsSync(index)) return { round: 0, documents: [] };
  try {
    const held = JSON.parse(readFileSync(index, "utf8"));
    return { round: Number(held.round) || 0, documents: Array.isArray(held.documents) ? held.documents : [] };
  } catch (e) {
    throw new DomainError(`The held portal documents ${index} could not be read (${e.message}). They were left as they are.`, 500);
  }
}

/* One held file: { ...document, bytes }, or null when the application holds none by that id. */
export function readHeldFile(id, docId, root) {
  const doc = readHeld(id, root).documents.find((d) => String(d.id) === String(docId));
  if (!doc) return null;
  try {
    return { ...doc, bytes: readFileSync(path.join(appDir(id, root), doc.file)) };
  } catch (e) {
    throw new DomainError(`The held portal document ${doc.id} could not be read (${e.code || e.message}).`, 500);
  }
}

/* The lock, waited for a little (two pushes at once queue); one older than a minute is a crashed write's. */
async function lock(dir) {
  const held = `${dir}.lock`;
  mkdirSync(path.dirname(dir), { recursive: true });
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
      else if (attempt >= 50) throw new DomainError("The portal documents are busy. Try again.", 503);
      else await pause(100);
    }
  }
}

async function writeFlushed(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, data);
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
        throw new DomainError(`The portal documents could not be saved (${e.code || e.message}).`, 500);
      }
      await pause(100 * attempt);
    }
  }
}

/*
 * The portal's push, the full set: `documents` is [{ id, type, doc_type, original_name, size, bytes? }]. An entry
 * with bytes is stored; one without keeps the held file of that id (its details updated); a held one that is not
 * listed is deleted. Answers { stored, kept, removed } once everything is on disk. An entry with no bytes and no
 * held file is refused before anything is written.
 */
export async function replaceHeld(id, { round, documents }, root) {
  const dir = appDir(id, root);
  const release = await lock(dir);
  try {
    const before = readHeld(id, root);
    const next = [];
    let stored = 0, kept = 0;
    for (const d of documents) {
      const had = before.documents.find((h) => String(h.id) === String(d.id));
      if (!d.bytes && !had) throw new DomainError(`${d.original_name}: the portal sent no file for it and LAS holds none yet.`, 400);
      next.push({ id: String(d.id), type: d.type, doc_type: d.doc_type || "", original_name: d.original_name, size: d.bytes ? d.bytes.length : had.size, file: d.bytes ? fileOf(d.id) : had.file });
      if (d.bytes) stored++;
      else kept++;
    }
    mkdirSync(dir, { recursive: true });
    for (const d of documents) if (d.bytes) await writeFlushed(path.join(dir, fileOf(d.id)), d.bytes);
    await writeFlushed(path.join(dir, "index.json"), JSON.stringify({ version: STORE_VERSION, round, documents: next }, null, 2));
    const live = new Set(next.map((d) => d.file));
    for (const name of readdirSync(dir)) if (name.endsWith(".bin") && !live.has(name)) rmSync(path.join(dir, name), { force: true });
    return { stored, kept, removed: before.documents.filter((h) => !next.some((n) => n.id === String(h.id))).length };
  } finally {
    release();
  }
}

/* The application's held files deleted, once SAP holds them. */
export async function clearHeld(id, root) {
  const dir = appDir(id, root);
  if (!existsSync(dir)) return;
  const release = await lock(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } finally {
    release();
  }
}
