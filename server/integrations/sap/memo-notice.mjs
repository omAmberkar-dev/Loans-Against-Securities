/*
 * A memo emailed to a portal customer (the Sanction Memo at the checker's approval, the Drawdown Memo at a drawdown's approval), kept in
 * SAP so the portal can show it in My Loans and the Notification Center (human, 2026-12-07). Order, per memo:
 *
 *   1. the PDF to SAP DMS (service "lasDms", as closure-dms.mjs does)
 *   2. one LasCommunication row (service "lasComm", entity set LasCommunication): mail_status "none", source_key = the notice's key
 *   3. one LasCommAttachment row linking the DMS document to that row
 *   4. the email
 *   5. mail_status "sent", or "failed" when the email did not go
 *
 * Property names are SAP's, from the service's $metadata (ZFS_SD_LASCOMM, checked 2026-12-07): snake_case, comm_id the SAP-generated key.
 * Every property is non-nullable, so every insert sends every property ("" when there is nothing).
 *
 * A SAP failure in 1-3 throws before the email: nothing is sent, and the approver is told (customerMail reports it as the email's error).
 * Idempotent on (customer_id, source_key): a row already there is returned and never overwritten; a repeat of an approval whose email went
 * is refused (not sent again); one whose email did not go is sent. A row with no attachment gets one on the repeat.
 *
 * Not one LUW: OData gives no transaction across the inserts. If a link or row is refused after the DMS upload, the DMS document is flagged
 * for deletion (DMS has no physical delete); the notice row may stay with no attachment, and the next approval adds it.
 *
 * Open, not in the spec: MEMO_DMS_CATEGORY (lasAttachment dms_category, 3 characters) and MEMO_PURPOSE (purpose, 20 characters) are fixed
 * here until the SAP team names them. The business partner is the recipient's (business_partner, 10 characters).
 *
 * PORTAL_MEMO_SAP=off skips the whole SAP write (tests, and a rollback): the email goes as before.
 */
import { randomUUID } from "node:crypto";
import { DomainError } from "../../services/errors.mjs";
import { toSapBase64 } from "../../services/customer-document-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { optionalSapService } from "./customer.mjs";
import { dmsPath } from "./customer-documents.mjs";
import { readAll } from "./security-class.mjs";
import { sha256Hex } from "../../services/sha256.mjs";

export const COMM_SET = "LasCommunication";
export const COMM_ATTACHMENT_SET = "LasCommAttachment";
export const COMM_BODY_MAX = 200000;
export const ATTACHMENT_MAX = 5 * 1024 * 1024;
// C67 as every notice attachment already in SAP (the migrated rows) uses; the SAP team confirms it before go-live (human, 2026-12-07).
export const MEMO_DMS_CATEGORY = "C67";
export const MEMO_PURPOSE = "MEMO";
export const memoSapOn = () => String(process.env.PORTAL_MEMO_SAP || "").toLowerCase() !== "off";

const text = (v) => String(v ?? "").trim();
const quote = (v) => text(v).replace(/'/g, "''");
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ZERO_GUID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;
/* A notice id: a GUID, never the all-zero one (SAP's empty key: two notices under it would be one row, and its attachments could not be told apart). */
const guid = (v) => {
  if (!GUID.test(text(v))) throw new DomainError(`SAP returned a notice id that is not a GUID: "${text(v).slice(0, 60)}".`, 502);
  if (ZERO_GUID.test(text(v))) throw new DomainError("The notice's id is the all-zero GUID, which links nothing: SAP did not take the id LAS sent.", 502);
  return text(v);
};
const ok = (res) => res.status >= 200 && res.status < 300;
const refusal = (what, res) =>
  res.status === 502 || res.status === 504
    ? new DomainError(`SAP could not be reached, so ${what} was not stored. ${odataErrorMessage(res.body)}`, 503)
    : new DomainError(`SAP refused ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);

/* The memo's files: `files` ([{ fileName, bytes }], a closure has two) or the single fileName/bytes. */
// An empty `files` is a notice with no PDF (a limit alert: its body is the email).
export const filesOf = (m) => (Array.isArray(m.files) ? m.files : [{ fileName: m.fileName, bytes: m.bytes }]);

export const isPdf = (bytes) => Buffer.from(bytes || []).subarray(0, 5).toString() === "%PDF-";

/* The SAP calls, swappable for the tests: { request (sapRequest), readAll }. */
const LIVE = { request: sapRequest, readAll };

/*
 * The memo as SAP keeps it: { customerId (the portal id digits), businessPartner, sourceKey, commType, subject, summary, body, sentTo,
 * applicationRef, sanctionNo, drawdownNo, docKind, docId, fileName, bytes, sentByUser, label }. `label` names the memo in the errors.
 */
export function commRowOf(m, sentAt = m.sentAt || new Date().toISOString(), commId = randomUUID()) {
  const body = text(m.body);
  if (body.length > COMM_BODY_MAX) console.error(`MEMO_SAP_BODY_CUT ${m.sourceKey}: ${body.length} characters, kept ${COMM_BODY_MAX}`);
  return {
    // LAS makes the key: SAP does not number it (rows written without one all got the all-zero GUID).
    comm_id: guid(commId),
    customer_id: text(m.customerId).slice(0, 10),
    business_partner: text(m.businessPartner).slice(0, 10),
    source_key: text(m.sourceKey).slice(0, 160),
    comm_type: text(m.commType).slice(0, 20),
    subject: text(m.subject).slice(0, 300),
    summary: text(m.summary).slice(0, 1000),
    body: body.slice(0, COMM_BODY_MAX),
    body_format: m.bodyFormat === "html" ? "html" : "text",
    sent_to: text(m.sentTo),
    application_ref: text(m.applicationRef).slice(0, 40),
    sanction_no: text(m.sanctionNo).slice(0, 40),
    drawdown_no: text(m.drawdownNo).slice(0, 40),
    doc_kind: text(m.docKind).slice(0, 20),
    doc_id: text(m.docId).slice(0, 200),
    attachment_names: filesOf(m).map((f) => text(f.fileName)).join(", ").slice(0, 300),
    sent_at: sentAt,
    sent_by_user: text(m.sentByUser).slice(0, 100) || "LAS",
    mail_status: "none",
  };
}

async function findRow(comm, customerId, sourceKey, io) {
  const filter = `$filter=${encodeURIComponent(`customer_id eq '${quote(customerId)}' and source_key eq '${quote(sourceKey)}'`)}`;
  const rows = await io.readAll(comm, COMM_SET, filter, "notice rows");
  return rows[0] || null;
}

async function findAttachments(comm, commId, io) {
  // comm_id is a GUID: a literal in OData V4, unquoted.
  const filter = `$filter=${encodeURIComponent(`comm_id eq ${guid(commId)}`)}`;
  return io.readAll(comm, COMM_ATTACHMENT_SET, filter, "notice attachments");
}

/* The PDF to DMS: { number, version }. A refusal that may have stored it throws, so the caller says so. */
async function uploadPdf(dms, m, io, f = filesOf(m)[0]) {
  const body = {
    FileName: text(f.fileName),
    MimeType: "application/pdf",
    Description: `${m.label} ${m.docId}`.slice(0, 40),
    Content: toSapBase64(Buffer.from(f.bytes).toString("base64")),
  };
  const res = await io.request(dms, "POST", "Document/SAP__self.Upload", "", body);
  if (!ok(res)) throw refusal(`the ${m.label}`, res);
  const number = text(res.body?.DocumentNumber).replace(/^0+(?=\d)/, "");
  if (!number) throw new DomainError(`SAP DMS answered HTTP ${res.status} without a document number for the ${m.label}.`, 502);
  return { number, version: text(res.body?.DocumentVersion) || "00" };
}

/* A DMS document whose link was refused is flagged for deletion; a failed flag is said in the error. */
async function flagDms(dms, doc, error, io) {
  try {
    const res = await io.request(dms, "POST", `${dmsPath(doc.number, doc.version)}/SAP__self.SetDeletionFlag`, "", {});
    if (!ok(res)) error.message += ` Document ${doc.number} (version ${doc.version}) could not be flagged for deletion in DMS: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`;
  } catch (e) {
    error.message += ` Document ${doc.number} (version ${doc.version}) could not be flagged for deletion in DMS either: ${e.message}`;
  }
  return error;
}

/* The attachment row: the DMS document linked to the notice row. A refusal flags the DMS document, then throws. */
async function linkAttachment(comm, dms, commId, m, doc, io, f = filesOf(m)[0], seq = 1) {
  if (f.bytes.length > ATTACHMENT_MAX) console.error(`MEMO_SAP_LARGE ${m.sourceKey}: ${f.bytes.length} bytes is over the ${ATTACHMENT_MAX} per-file limit; stored anyway`);
  const row = {
    comm_id: guid(commId),
    seq: String(seq).padStart(3, "0"),
    purpose: MEMO_PURPOSE,
    file_name: text(f.fileName).slice(0, 255),
    content_type: "application/pdf",
    size_bytes: f.bytes.length,
    sha256: sha256Hex(f.bytes),
    dms_doc_number: doc.number.slice(0, 25),
    dms_doc_version: doc.version.slice(0, 2),
    dms_category: MEMO_DMS_CATEGORY,
  };
  try {
    const res = await io.request(comm, "POST", COMM_ATTACHMENT_SET, "", row);
    if (!ok(res)) throw refusal(`the ${m.label} attachment`, res);
  } catch (e) {
    throw await flagDms(dms, doc, e, io);
  }
}

/* Uploads and links every file of a row that has none. */
async function attachAll(comm, dms, commId, m, io) {
  const files = filesOf(m);
  for (let i = 0; i < files.length; i++) await linkAttachment(comm, dms, commId, m, await uploadPdf(dms, m, io, files[i]), io, files[i], i + 1);
}

/*
 * Stores the memo in SAP, before its email. Resolves { commId, existing, mailStatus }; throws when SAP cannot store it (the email must
 * then not go). A customer id of "" means not a portal customer: nothing is stored and { skipped } comes back.
 */
export async function storeMemo(m, { comm = optionalSapService("lasComm"), dms = optionalSapService("lasDms"), io = LIVE } = {}) {
  if (!text(m.customerId)) return { skipped: "not a portal customer" };
  if (!filesOf(m).every((f) => isPdf(f.bytes))) throw new DomainError(`The ${m.label} is not a PDF, so it was not stored in SAP.`, 500);
  if (!comm || !dms) throw new DomainError(`SAP is not set up for customer notices (lasComm / lasDms), so the ${m.label} was not stored.`, 503);

  const held = await findRow(comm, m.customerId, m.sourceKey, io);
  if (held) {
    const attachments = await findAttachments(comm, held.comm_id, io);
    // A row from an earlier try that stopped before its attachment: the attachment is added now.
    if (!attachments.length) await attachAll(comm, dms, held.comm_id, m, io);
    return { commId: held.comm_id, existing: true, mailStatus: held.mail_status || "none" };
  }

  // The order: the DMS document first, then the notice row, then the attachment row.
  const docs = [];
  for (const f of filesOf(m)) docs.push(await uploadPdf(dms, m, io, f));
  const commId = randomUUID();
  try {
    const res = await io.request(comm, "POST", COMM_SET, "", commRowOf(m, undefined, commId));
    if (!ok(res)) throw refusal(`the ${m.label} notice`, res);
    // The key SAP kept must be the one LAS sent, or the attachment would link to another row.
    if (guid(res.body?.comm_id).toLowerCase() !== commId) throw new DomainError(`SAP stored the ${m.label} notice under a different id than the one LAS sent.`, 502);
  } catch (e) {
    for (const d of docs) await flagDms(dms, d, e, io);
    throw e;
  }
  const files = filesOf(m);
  for (let i = 0; i < files.length; i++) await linkAttachment(comm, dms, commId, m, docs[i], io, files[i], i + 1);
  return { commId, existing: false, mailStatus: "none" };
}

/* mail_status on the row. Never throws: the email already went or did not; the row says which as far as SAP was told. */
export async function setMailStatus(comm, commId, status, io = LIVE) {
  try {
    const res = await io.request(comm, "PATCH", `${COMM_SET}(comm_id=${guid(commId)})`, "", { mail_status: status });
    if (!ok(res)) console.error(`MEMO_SAP_STATUS_FAILED ${commId} ${status}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`);
  } catch (e) {
    console.error(`MEMO_SAP_STATUS_FAILED ${commId} ${status}: ${e.message}`);
  }
}

/*
 * Stores the memo, sends its email with `send()`, and records mail_status. Resolves send()'s result. Throws before the email when SAP
 * cannot store the memo, and when the memo was already sent (a repeat approval).
 */
export async function sendWithMemo(m, send, deps = {}) {
  if (!memoSapOn() || !text(m.customerId)) return send();
  const stored = await storeMemo(m, deps);
  if (stored.skipped) return send();
  if (stored.existing && stored.mailStatus === "sent")
    throw new DomainError(`The ${m.label} for ${m.docId} was already sent to the customer; it is not sent again.`, 409);
  const comm = deps.comm || optionalSapService("lasComm");
  const io = deps.io || LIVE;
  let out;
  try {
    out = await send();
  } catch (e) {
    await setMailStatus(comm, stored.commId, "failed", io);
    throw e;
  }
  await setMailStatus(comm, stored.commId, "sent", io);
  return out;
}
