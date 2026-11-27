/*
 * Where a loan application came from, kept in SAP instead of data/portal-loan-origin.json (no-database plan, 2026-11-27):
 * ZFS_SD_LASREQ (service "lasReq"), entity LasLoanOrigin (T050, key company_code + sr_no) and LasLoanOriginLine (T051, key ... +
 * line_no). Properties are the table columns, snake_case. The origin record the rest of LAS uses is unchanged:
 *   { portalId, submittedAt, purpose, collateral, remarks, requestedAmount, tenureMonths, lines?, resubmittedAt?, pushback? }
 *
 *   T050  customer_id = portalId, submitted_at, purpose, requested_amount, currency, tenure_months (0 = none), resubmitted_at,
 *         pushback_status + pushback_round (the summary of the return in T024/T025; the rounds themselves are not kept here).
 *   T050 remarks   JSON { remarks, extra }: the customer's remarks and every other field of the record (the free-form collateral
 *         objects, the priced lines, anything added later), so nothing the file kept is lost.
 *   T051  one line per collateral object that names its product type, security and quantity (productType|product_type, securityId|
 *         security_id|securityClass|isin, quantity): what SAP's line carries; the object itself is also in extra.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const ORIGIN_SET = "LasLoanOrigin";
export const LINE_SET = "LasLoanOriginLine";

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const text = (v) => String(v ?? "").trim();
const pad = (n, width) => String(n).padStart(width, "0");

/* "<companyCode>-<srNo>" (the store's key) → { companyCode, srNo } with SAP's NUMC 8 sr_no. */
export function splitKey(key) {
  const at = String(key).indexOf("-");
  const companyCode = String(key).slice(0, at);
  const srNo = String(key).slice(at + 1);
  if (at < 1 || !srNo) throw new DomainError(`"${key}" is not a loan application key.`, 400);
  return { companyCode, srNo: /^\d+$/.test(srNo) ? pad(srNo, 8) : srNo };
}
const originPath = (companyCode, srNo) => `${ORIGIN_SET}(company_code='${quote(companyCode)}',sr_no='${quote(srNo)}')`;
const linePath = (companyCode, srNo, lineNo) => `${LINE_SET}(company_code='${quote(companyCode)}',sr_no='${quote(srNo)}',line_no='${pad(lineNo, 3)}')`;
export const keyOf = (row) => `${text(row.company_code)}-${text(row.sr_no).replace(/^0+(?=\d)/, "")}`;
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

const MAPPED = new Set(["portalId", "submittedAt", "purpose", "remarks", "requestedAmount", "tenureMonths", "resubmittedAt", "pushback", "form", "startDate", "penalInterest"]);

/* The T050 body of an origin record. */
export function rowOf(key, origin) {
  const { companyCode, srNo } = splitKey(key);
  const extra = Object.fromEntries(Object.entries(origin).filter(([k]) => !MAPPED.has(k)));
  return {
    company_code: companyCode,
    sr_no: srNo,
    customer_id: text(origin.portalId).slice(0, 10),
    submitted_at: origin.submittedAt || null,
    purpose: String(origin.purpose ?? "").slice(0, 1000),
    requested_amount: String(Number(origin.requestedAmount) || 0),
    currency: "INR",
    tenure_months: Number(origin.tenureMonths) || 0,
    resubmitted_at: origin.resubmittedAt || null,
    form: text(origin.form).slice(0, 20),
    start_date_cust: /^\d{4}-\d{2}-\d{2}$/.test(text(origin.startDate)) ? text(origin.startDate) : null,
    penal_interest_cust: origin.penalInterest == null || origin.penalInterest === "" ? 0 : Number(origin.penalInterest) || 0,
    pushback_status: text(origin.pushback?.status).slice(0, 30),
    pushback_round: Number(origin.pushback?.round) || 0,
    remarks: JSON.stringify({ remarks: origin.remarks ?? "", extra }),
  };
}

/* The T051 lines of an origin record: the collateral objects that name their product, security and quantity. */
export function linesOf(origin) {
  const lines = [];
  for (const c of Array.isArray(origin.collateral) ? origin.collateral : []) {
    const product = text(c?.productType ?? c?.product_type);
    const security = text(c?.securityId ?? c?.security_id ?? c?.securityClass ?? c?.isin);
    const quantity = Number(c?.quantity);
    if (!product && !security) continue;
    lines.push({ product_type: product.slice(0, 10), security_id: security.slice(0, 120), quantity: Number.isFinite(quantity) ? String(quantity) : "0" });
  }
  return lines;
}

/* An origin record from a T050 row. The fields kept in `extra` come back as they were. */
export function originOf(row) {
  let parsed = { remarks: "", extra: {} };
  try {
    const v = JSON.parse(row.remarks || "{}");
    if (v && typeof v === "object") parsed = { remarks: v.remarks ?? "", extra: v.extra && typeof v.extra === "object" ? v.extra : {} };
  } catch {
    parsed = { remarks: String(row.remarks ?? ""), extra: {} };
  }
  const round = Number(row.pushback_round) || 0;
  return {
    ...parsed.extra,
    portalId: text(row.customer_id),
    submittedAt: row.submitted_at || "",
    purpose: row.purpose || "",
    remarks: parsed.remarks,
    requestedAmount: Number(row.requested_amount) || 0,
    tenureMonths: Number(row.tenure_months) || null,
    ...(row.resubmitted_at && { resubmittedAt: row.resubmitted_at }),
    ...(text(row.form) && { form: text(row.form) }),
    ...(row.start_date_cust && { startDate: row.start_date_cust }),
    ...(Number(row.penal_interest_cust) && { penalInterest: Number(row.penal_interest_cust) }),
    ...(text(row.pushback_status) && { pushback: { status: text(row.pushback_status), round } }),
  };
}

/* { "<companyCode>-<srNo>": origin } for every application SAP holds an origin for. */
export async function readOriginsFromSap(service, deps = {}) {
  const rows = await (deps.readAll || readAll)(service, ORIGIN_SET, "", "loan application origins");
  return Object.fromEntries(rows.map((r) => [keyOf(r), originOf(r)]));
}

/* One application's origin, or undefined. */
export async function readOriginFromSap(service, key, deps = {}) {
  const request = deps.request || sapRequest;
  const { companyCode, srNo } = splitKey(key);
  const res = await request(service, "GET", originPath(companyCode, srNo));
  if (res.status === 404) return undefined;
  if (!ok(res)) throw refused(`the origin of application ${key}`, res);
  return originOf(res.body);
}

/* Adds (or replaces) one application's origin: the T050 row, then its T051 lines (the old lines out, the new in). */
export async function recordOriginInSap(service, key, origin, deps = {}) {
  const request = deps.request || sapRequest;
  const { companyCode, srNo } = splitKey(key);
  const body = rowOf(key, origin);
  const held = await request(service, "GET", originPath(companyCode, srNo));
  if (held.status === 404) {
    const made = await request(service, "POST", ORIGIN_SET, "", body);
    if (!ok(made)) throw refused(`the origin of application ${key}`, made);
  } else if (ok(held)) {
    const { company_code, sr_no, ...change } = body;
    const patched = await request(service, "PATCH", originPath(companyCode, srNo), "", change, { "If-Match": held.body?.["@odata.etag"] || "*" });
    if (!ok(patched)) throw refused(`the origin of application ${key}`, patched);
  } else throw refused(`the origin of application ${key}`, held);
  const filter = `$filter=${encodeURIComponent(`company_code eq '${quote(companyCode)}' and sr_no eq '${quote(srNo)}'`)}`;
  for (const old of await (deps.readAll || readAll)(service, LINE_SET, filter, "origin lines")) {
    const del = await request(service, "DELETE", linePath(companyCode, srNo, old.line_no), "", undefined, { "If-Match": old["@odata.etag"] || "*" });
    if (!ok(del) && del.status !== 404) throw refused(`the removal of an old line of application ${key}`, del);
  }
  for (const [index, line] of linesOf(origin).entries()) {
    const res = await request(service, "POST", LINE_SET, "", { company_code: companyCode, sr_no: srNo, line_no: pad(index + 1, 3), ...line });
    if (!ok(res)) throw refused(`a line of application ${key}`, res);
  }
}
