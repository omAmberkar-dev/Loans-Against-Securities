/*
 * TPI's collateral pledging API (human, 2026-11-03): the HTTP mapping only. The workflow rules
 * (who may initiate, what the checker may decide) are in controllers/pledging.controller.mjs and
 * src/utils/pledging.js; the body is services/tpi-collateral.mjs's.
 *
 *   URL    config/verification-services.json, key PLEDGING, with the other TPI services
 *          (identity-verification.mjs serviceUrl, read on every call). No auth.
 *   GET    <url>  every record; there are no filters (a query parameter answers 400
 *          "Unsupported query parameter", /<id> 404):
 *            { found, record_count, collateral_count, truncated, checked_at,
 *              records: [{ CompanyCode, SanctionNo, CustomerNo, CustomerName,
 *                          Collateral: [{ Id, CollateralType, Security, ISIN, DematNumber,
 *                                         Quantity, CollateralValue, TotalValue, LTV,
 *                                         MaxLoanAmount, Status, StatusDesc, CreatedAt,
 *                                         UpdatedAt }] }] }
 *          The status is per line: 01 Initiated, 02 Pledged. `truncated` is passed on (the list
 *          may be incomplete); no paging is assumed.
 *   POST   <url>  the body of buildTpiCollateralRequest, with SanctionNo = the SAP SrNo: creates
 *          a record. Its success answer is not known: any 2xx is taken, kept as it is, and the
 *          record is confirmed by reading the list again. Errors are { error, fields }; `error`
 *          is what the user is told. Validation is sequential ("CompanyCode is required.").
 *
 * The list is kept for CACHE_MS, so one screen load does not call TPI for each part of it;
 * reads made at the same moment share one call. `fresh` reads skip it (the duplicate check
 * before a POST, the checker's decision, the screen's Refresh). Mapped to LAS's camelCase here,
 * TPI's names stay at this boundary.
 */
import { DomainError } from "../services/errors.mjs";
import { serviceUrl } from "./identity-verification.mjs";

export const TPI_PLEDGING = "PLEDGING";
export const CACHE_MS = 5000;
const text = (v) => String(v ?? "").trim();
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/* The URL; a DomainError (503) while it is not set up. */
export function pledgingUrl() {
  try {
    return serviceUrl(TPI_PLEDGING);
  } catch (e) {
    throw new DomainError(`TPI's collateral pledging API is not set up. ${e.message}`, 503);
  }
}

/* One TPI collateral line → LAS's. */
export const lineFromTpi = (l) => ({
  id: l?.Id ?? null,
  // T003's line number, TPI's key of the line (human, 2026-11-16).
  lineNo: text(l?.LineNo ?? l?.line_no),
  collateralType: text(l?.CollateralType),
  security: text(l?.Security),
  isin: text(l?.ISIN),
  dematNumber: text(l?.DematNumber),
  quantity: num(l?.Quantity),
  collateralValue: num(l?.CollateralValue),
  totalValue: num(l?.TotalValue),
  ltv: num(l?.LTV),
  maxLoanAmount: num(l?.MaxLoanAmount),
  status: text(l?.Status),
  statusDesc: text(l?.StatusDesc),
  createdAt: text(l?.CreatedAt),
  updatedAt: text(l?.UpdatedAt),
});

/* One TPI record → LAS's. */
export const recordFromTpi = (r) => ({
  companyCode: text(r?.CompanyCode),
  sanctionNo: text(r?.SanctionNo),
  customerNo: text(r?.CustomerNo),
  customerName: text(r?.CustomerName),
  lines: (Array.isArray(r?.Collateral) ? r.Collateral : []).map(lineFromTpi),
});

/* TPI's GET answer → { records, recordCount, collateralCount, truncated, checkedAt }. A shape
   LAS does not recognise is a 502, never an empty list (which would read as "not initiated"). */
export function pledgingListFromTpi(body) {
  if (!Array.isArray(body?.records)) throw new DomainError("TPI answered the pledging list in a shape LAS does not recognise (no records list).", 502);
  const records = body.records.map(recordFromTpi);
  return {
    records,
    recordCount: num(body.record_count) ?? records.length,
    collateralCount: num(body.collateral_count) ?? records.reduce((t, r) => t + r.lines.length, 0),
    truncated: body.truncated === true,
    checkedAt: text(body.checked_at),
  };
}

/* TPI's reason in an error answer ({ error, fields }). */
export const tpiError = (body) =>
  text([body?.error, body?.error?.message, body?.message].find((v) => typeof v === "string" && v.trim()));

/* One call: { status, body } (body undefined when not JSON). Unreachable or silent: 503. */
async function call(url, method, body, timeout) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const why = e?.name === "TimeoutError" ? `no answer in ${Math.round(timeout / 1000)} s` : e?.cause?.code || e?.message || "no connection";
    throw Object.assign(new DomainError(`TPI's collateral pledging API could not be reached (${why}).`, 503), { unanswered: true });
  }
  return { status: r.status, body: await r.json().catch(() => undefined) };
}

let cache = null; // { url, at, list }
let reading = null; // { url, promise }

/* Every pledging record TPI holds, mapped. A failure throws (503 unreachable, 502 refused). */
export async function readPledging({ fresh = false, timeout = 15000 } = {}) {
  const url = pledgingUrl();
  if (!fresh && cache?.url === url && Date.now() - cache.at < CACHE_MS) return cache.list;
  if (!fresh && reading?.url === url) return reading.promise;
  const promise = (async () => {
    const r = await call(url, "GET", undefined, timeout);
    if (r.status !== 200) {
      const why = tpiError(r.body);
      throw new DomainError(`TPI refused the pledging list (HTTP ${r.status})${why ? `: ${why}` : "."}`, 502);
    }
    const list = pledgingListFromTpi(r.body);
    cache = { url, at: Date.now(), list };
    return list;
  })();
  reading = { url, promise };
  try {
    return await promise;
  } finally {
    if (reading?.promise === promise) reading = null;
  }
}

/* Forgets the cached list (after a POST, and for the tests). */
export const forgetPledging = () => {
  cache = null;
  reading = null;
};

/* POST one application's body: { status, answer } for a 2xx. A refusal is a DomainError with
   TPI's `error` (and its `fields`); no answer in time says the outcome is not known. */
export async function postPledging(body, { timeout = 20000 } = {}) {
  const url = pledgingUrl();
  let r;
  try {
    r = await call(url, "POST", body, timeout);
  } catch (e) {
    if (e.unanswered)
      e.message += " TPI may or may not have created the record: LAS reads TPI's list before sending again, so trying again cannot duplicate it.";
    throw e;
  } finally {
    forgetPledging();
  }
  if (r.status < 200 || r.status >= 300) {
    const why = tpiError(r.body);
    const e = new DomainError(`TPI refused the pledging request (HTTP ${r.status})${why ? `: ${why}` : "."}`, r.status >= 500 ? 502 : 422);
    if (r.body?.fields && typeof r.body.fields === "object") e.fields = r.body.fields;
    throw e;
  }
  return { status: r.status, answer: r.body ?? null };
}
