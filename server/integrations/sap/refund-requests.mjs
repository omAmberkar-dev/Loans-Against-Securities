/*
 * The refund requests, kept in SAP instead of data/refund-requests.json (no-database plan, 2026-11-27): ZFS_SD_LASREQ (service "lasReq"),
 * entities LasRefundRequest (T054, key refund_req_id), LasRefundLine (T055, ... + line_no: one per receipt) and LasRefundFiDoc (T056,
 * ... + seq: the FI documents of the refund). Properties are the table columns, snake_case. The request the controllers use is
 * unchanged ({ id, companyCode, asOf, customer, customerName, amount, lines, status, requestedBy, ..., history, result, doneReceipts }):
 *
 *   readRequestsFromSap(service)        { requests } newest first, as the file store gave it
 *   saveRequestsToSap(service, data)    writes the requests that changed since they were read (a new one is created); the controllers
 *                                       read, change some requests in place and save the whole, as they did with the file
 *
 * T054 holds the fields SAP has columns for; `remarks` is JSON { remarks, extra }: the rejection or decline remarks, and everything
 * else of the request (its history, the receipts it keeps in full, doneReceipts, the portal's fields), so nothing the file kept is lost.
 * T055 and T056 are written for SAP's own reading (the receipts and the FI documents); the request's `lines` come back from `extra`.
 * Receipt amounts are paise in the request and rupees in T055.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const REQUEST_SET = "LasRefundRequest";
export const LINE_SET = "LasRefundLine";
export const FIDOC_SET = "LasRefundFiDoc";

const SNAP = Symbol("refundSnapshot");
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const pad = (n, width = 3) => String(n).padStart(width, "0");
const ok = (res) => res.status >= 200 && res.status < 300;
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? text(v).slice(0, 10) : null);
/* A decimal goes to SAP as a JSON number: a quoted "1685.53" is refused (Edm.Decimal), found by the first live write, 2026-12-03. */
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const requestPath = (id) => `${REQUEST_SET}(refund_req_id='${quote(id)}')`;
const lineKey = (id, no) => `${LINE_SET}(refund_req_id='${quote(id)}',line_no='${pad(no)}')`;
const fiKey = (id, seq) => `${FIDOC_SET}(refund_req_id='${quote(id)}',seq='${pad(seq)}')`;
const forRequest = (id) => `$filter=${encodeURIComponent(`refund_req_id eq '${quote(id)}'`)}`;
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* The request fields that have a T054 column; the rest goes to `extra`. */
const MAPPED = new Set([
  "id", "companyCode", "asOf", "customer", "customerId", "customerName", "amount", "status", "source", "note", "requestedBy", "requestedAt", "forwardedBy",
  "forwardedAt", "declinedBy", "declinedAt", "rejectedBy", "rejectedAt", "claimedBy", "claimedAt", "approvedBy", "approvedAt", "lastError",
  "remarks", "result",
]);
const DATES = ["requestedAt", "forwardedAt", "declinedAt", "rejectedAt", "claimedAt", "approvedAt"];
const BY = ["requestedBy", "forwardedBy", "declinedBy", "rejectedBy", "claimedBy", "approvedBy"];
const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/* The T054 body of a request. */
export function headOf(r) {
  const extra = Object.fromEntries(Object.entries(r).filter(([k]) => !MAPPED.has(k)));
  const result = r.result || {};
  return {
    refund_req_id: text(r.id).slice(0, 11),
    company_code: text(r.companyCode).slice(0, 4),
    as_of: day(r.asOf),
    // `customer` is the SAP business partner; customer_id is the portal's RequestID (CR…) where the request came from it.
    business_partner: text(r.customer).slice(0, 10),
    customer_id: text(r.customerId).slice(0, 10),
    customer_name: text(r.customerName).slice(0, 200),
    amount: money(r.amount),
    currency: "INR",
    status: text(r.status).slice(0, 12),
    source: text(r.source).slice(0, 10),
    note: text(r.note).slice(0, 500),
    ...Object.fromEntries(BY.map((k) => [snake(k), text(r[k]).slice(0, 100)])),
    ...Object.fromEntries(DATES.map((k) => [snake(k), r[k] || null])),
    last_error: text(r.lastError).slice(0, 300),
    done: r.status === "Approved",
    result_refunded: money(result.refunded),
    result_message: text(result.message).slice(0, 255),
    emailed: !!result.emailed,
    email_to: text(result.emailTo).slice(0, 241),
    refund_date: day(r.approvedAt),
    remarks: JSON.stringify({ remarks: r.remarks ?? "", extra: { ...extra, ...(Array.isArray(result.documents) && result.documents.length && { documents: result.documents }) } }),
  };
}

/* The T055 lines of a request: one per receipt, the receipt's amounts in rupees. */
export function lineRowsOf(r) {
  const done = new Set(r.doneReceipts || []);
  return (Array.isArray(r.lines) ? r.lines : []).map((l, i) => {
    const rc = l.receipt || {};
    return {
      refund_req_id: text(r.id).slice(0, 11),
      line_no: pad(i + 1),
      receipt_company_code: text(r.companyCode).slice(0, 4),
      receipt_sr_no: /^\d+$/.test(text(rc.srNo)) ? pad(rc.srNo, 8) : text(rc.srNo).slice(0, 8),
      receipt_date: day(rc.date),
      sanction_no: text(rc.sanctionNo).slice(0, 13),
      disbursement_no: text(rc.disbursementNo).slice(0, 20),
      utr_no: text(rc.utrNo).slice(0, 22),
      receipt_amount: money((Number(rc.amount) || 0) / 100),
      kept_for_dues: money((Number(rc.dues) || 0) / 100),
      refund_amount: money(l.amount),
      done: done.has(text(l.receiptId)),
    };
  });
}

/* The T056 rows of a request's FI documents ("number/fiscal year"). */
export function fiRowsOf(r) {
  return (Array.isArray(r.result?.documents) ? r.result.documents : []).map((d, i) => {
    const [no, year] = text(d).split("/");
    return { refund_req_id: text(r.id).slice(0, 11), seq: pad(i + 1), fi_document_no: text(no).slice(0, 10), fiscal_year: text(year).slice(0, 4) };
  });
}

/* The request's lines from its T055 rows, for a request that has none in `extra` (one the portal wrote straight to SAP, whose
   receipts are only its T055 rows). Ids and amounts as the approval reads them: the receipt book's "<company>/<serial>", rupees on the
   line, paise on the receipt. `remaining` is what the portal offered (receipt amount less kept for dues). */
export function linesFromRows(rows, request = {}) {
  const paise = (v) => Math.round((Number(v) || 0) * 100);
  return [...rows]
    .sort((a, b) => String(a.line_no).localeCompare(String(b.line_no)))
    .map((row) => {
      const company = text(row.receipt_company_code), srNo = text(row.receipt_sr_no);
      const amount = paise(row.receipt_amount), dues = paise(row.kept_for_dues);
      return {
        receiptId: `${company}/${srNo}`,
        amount: Number(row.refund_amount) || 0,
        receipt: {
          srNo,
          date: day(row.receipt_date) || "",
          customer: text(request.customer),
          customerName: text(request.customerName),
          sanctionNo: text(row.sanction_no),
          disbursementNo: text(row.disbursement_no),
          utrNo: text(row.utr_no),
          amount,
          dues,
          remaining: Math.max(0, amount - dues),
        },
      };
    });
}

/* A request from its T054 row (and its T056 documents). `extra.lines` has the receipts in full; without them, its T055 rows do. */
export function requestOf(row, fiDocs = [], lineRows = []) {
  let parsed = { remarks: "", extra: {} };
  try {
    const v = JSON.parse(row.remarks || "{}");
    if (v && typeof v === "object") parsed = { remarks: v.remarks ?? "", extra: v.extra && typeof v.extra === "object" ? v.extra : {} };
  } catch {
    parsed = { remarks: String(row.remarks ?? ""), extra: {} };
  }
  const { documents, ...extra } = parsed.extra;
  const r = {
    ...extra,
    id: text(row.refund_req_id),
    companyCode: text(row.company_code),
    asOf: row.as_of || "",
    customer: text(row.business_partner) || text(row.customer_id),
    customerName: text(row.customer_name),
    amount: Number(row.amount) || 0,
    status: text(row.status),
  };
  if (text(row.customer_id)) r.customerId = text(row.customer_id);
  if (text(row.source)) r.source = text(row.source);
  if (text(row.note)) r.note = text(row.note);
  for (const k of BY) if (text(row[snake(k)])) r[k] = text(row[snake(k)]);
  for (const k of DATES) if (row[snake(k)]) r[k] = row[snake(k)];
  if (text(row.last_error)) r.lastError = text(row.last_error);
  if (parsed.remarks) r.remarks = parsed.remarks;
  if (!Array.isArray(r.lines)) r.lines = [];
  if (!r.lines.length && lineRows.length) r.lines = linesFromRows(lineRows, r);
  if (!Array.isArray(r.history)) r.history = [];
  const docs = fiDocs.length ? fiDocs.map((d) => `${text(d.fi_document_no)}/${text(d.fiscal_year)}`) : documents || [];
  if (r.status === "Approved" || text(row.result_message) || docs.length)
    r.result = { refunded: Number(row.result_refunded) || r.amount, message: text(row.result_message), emailed: !!row.emailed, emailTo: text(row.email_to), documents: docs };
  return r;
}

/* { requests } newest first, each remembered as read so that a save writes only what changed. */
export async function readRequestsFromSap(service, deps = {}) {
  const all = deps.readAll || readAll;
  const [rows, fiRows, lineRows] = await Promise.all([
    all(service, REQUEST_SET, "", "refund requests"),
    all(service, FIDOC_SET, "", "refund FI documents"),
    all(service, LINE_SET, "", "refund lines"),
  ]);
  const fiBy = new Map();
  for (const d of fiRows.sort((a, b) => String(a.seq).localeCompare(String(b.seq)))) fiBy.set(d.refund_req_id, [...(fiBy.get(d.refund_req_id) || []), d]);
  const lineBy = new Map();
  for (const l of lineRows) lineBy.set(l.refund_req_id, [...(lineBy.get(l.refund_req_id) || []), l]);
  const requests = rows.map((row) => requestOf(row, fiBy.get(row.refund_req_id) || [], lineBy.get(row.refund_req_id) || [])).sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)));
  const data = { requests };
  Object.defineProperty(data, SNAP, { value: new Map(requests.map((r) => [r.id, signature(r)])), enumerable: false });
  return data;
}

const signature = (r) => JSON.stringify(r);
const childSignature = (r) => JSON.stringify([lineRowsOf(r), fiRowsOf(r)]);

/* Writes the requests that are new or changed since the read: the T054 row, and its lines and FI documents when those changed. */
export async function saveRequestsToSap(service, data, deps = {}) {
  const request = deps.request || sapRequest;
  const all = deps.readAll || readAll;
  const seen = data[SNAP] instanceof Map ? data[SNAP] : new Map();
  for (const r of data.requests) {
    if (seen.get(r.id) === signature(r)) continue;
    if (!text(r.id)) throw new DomainError("A refund request has no id.", 500);
    const body = headOf(r);
    const held = await request(service, "GET", requestPath(r.id));
    if (held.status === 404) {
      // SAP numbers a refund request itself (early numbering, range ZFS_LAS24): it dumps if the caller supplies the id. So the
      // request is created without one and LAS adopts the number SAP answers with, in place (2026-12-03: first live write).
      const { refund_req_id, ...createBody } = body;
      const made = await request(service, "POST", REQUEST_SET, "", createBody);
      if (!ok(made)) throw refused(`the refund request ${r.id}`, made);
      const assigned = text(made.body?.refund_req_id);
      if (!assigned) throw new DomainError(`SAP created refund request ${r.id} but did not answer with its number, so it cannot be kept.`, 502);
      r.id = assigned;
    } else if (ok(held)) {
      const { refund_req_id, ...change } = body;
      const patched = await request(service, "PATCH", requestPath(r.id), "", change, { "If-Match": held.body?.["@odata.etag"] || "*" });
      if (!ok(patched)) throw refused(`the refund request ${r.id}`, patched);
    } else throw refused(`the refund request ${r.id}`, held);
    // The lines and FI documents: only when they differ from what the request had when it was read.
    if (!seen.has(r.id) || childChanged(JSON.parse(seen.get(r.id)), r)) {
      for (const [set, keyOf] of [[LINE_SET, (o) => lineKey(r.id, o.line_no)], [FIDOC_SET, (o) => fiKey(r.id, o.seq)]]) {
        for (const old of await all(service, set, forRequest(r.id), "refund rows")) {
          const del = await request(service, "DELETE", keyOf(old), "", undefined, { "If-Match": old["@odata.etag"] || "*" });
          if (!ok(del) && del.status !== 404) throw refused(`the removal of an old row of refund request ${r.id}`, del);
        }
      }
      for (const row of lineRowsOf(r)) {
        const res = await request(service, "POST", LINE_SET, "", row);
        if (!ok(res)) throw refused(`a receipt of refund request ${r.id}`, res);
      }
      for (const row of fiRowsOf(r)) {
        const res = await request(service, "POST", FIDOC_SET, "", row);
        if (!ok(res)) throw refused(`an FI document of refund request ${r.id}`, res);
      }
    }
    seen.set(r.id, signature(r));
  }
  return data;
}

/* True when the receipts, what was refunded of them, or the FI documents differ between the request as read and as it is now. */
function childChanged(wasJson, now) {
  const was = typeof wasJson === "string" ? JSON.parse(wasJson) : wasJson;
  return childSignature(was) !== childSignature(now);
}
