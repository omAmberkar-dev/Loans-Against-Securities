/*
 * The workflow of a drawdown a customer requested on the portal, kept on the drawdown's own SAP row (LasDrawdown, T004, service "lasDrawdown")
 * instead of data/portal-drawdowns.json (AGENTS.md; Rakshit's migration plan, #las 2026-12-02; decision 2026-12-03: extra columns on T004).
 * The columns SAP must add are listed in docs/abap/ZFS_LAS_WEB_T004-portal-drawdown.md:
 *
 *   PortalCustomerId (10)  PortalSanctionId (13)  PortalStage (10)  PortalRound (3, a NUMC string)  PortalSubmittedAt  PortalTermsJson  PortalHistoryJson
 *
 * A row with an empty PortalCustomerId is the maker's own drawdown, not a portal request. The record the integration uses is the file store's, unchanged:
 *
 *   { portalId, partner, sanctionId, sanctionNo, stage, round, submittedAt, terms, history: [{ at, by, action, remark, round }] }
 *
 *   readPortalDrawdownsFromSap(service)              { "<companyCode>-<SrNo>": record } for every portal row
 *   updatePortalDrawdownInSap(service, key, change)  change(current record or undefined) → the new record, PATCHed onto the row with its
 *                                                    ETag (a 412 is read and decided once more): the row's ETag replaces the file's lock
 *
 * `partner` and `sanctionNo` are the row's own BusinessPartner and SanctionNo and are never written here.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { drawdownRowPath } from "./drawdown.mjs";
import { readAll } from "./security-class.mjs";

export const DRAWDOWN_SET = "LasDrawdown";
export const PORTAL_COLUMNS = ["PortalCustomerId", "PortalSanctionId", "PortalStage", "PortalRound", "PortalSubmittedAt", "PortalTermsJson", "PortalHistoryJson"];

const text = (v) => String(v ?? "").trim();
const ok = (res) => res.status >= 200 && res.status < 300;
const keyOf = (companyCode, srNo) => `${text(companyCode)}-${text(srNo)}`;
const iso = (v) => {
  const d = new Date(text(v));
  return text(v) && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};
const json = (v, fallback) => {
  try {
    const parsed = JSON.parse(text(v) || "null");
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

/* A LasDrawdown row → the portal record the integration takes, or null when the row is not a portal request. */
export function recordOf(row) {
  if (!text(row?.PortalCustomerId)) return null;
  return {
    portalId: text(row.PortalCustomerId),
    partner: text(row.BusinessPartner),
    sanctionId: text(row.PortalSanctionId),
    sanctionNo: text(row.SanctionNo),
    stage: text(row.PortalStage),
    round: Number(row.PortalRound) || 1,
    submittedAt: text(row.PortalSubmittedAt),
    terms: json(row.PortalTermsJson, {}),
    history: json(row.PortalHistoryJson, []),
  };
}

/* The columns of a record, as PATCHed onto the row. */
export const columnsOf = (r) => ({
  PortalCustomerId: text(r.portalId).slice(0, 10),
  PortalSanctionId: text(r.sanctionId).slice(0, 13),
  PortalStage: text(r.stage).slice(0, 10),
  PortalRound: String(Math.min(999, Math.max(1, Number(r.round) || 1))).padStart(3, "0"),
  PortalSubmittedAt: iso(r.submittedAt),
  PortalTermsJson: JSON.stringify(r.terms || {}),
  PortalHistoryJson: JSON.stringify(r.history || []),
});

export async function readPortalDrawdownsFromSap(service, deps = {}) {
  const all = deps.readAll || readAll;
  const rows = await all(service, DRAWDOWN_SET, `$filter=${encodeURIComponent("PortalCustomerId ne ''")}`, "portal drawdowns");
  const out = {};
  for (const row of rows) {
    const record = recordOf(row);
    if (record) out[keyOf(row.CompanyCode, row.SrNo)] = record;
  }
  return out;
}

export async function updatePortalDrawdownInSap(service, key, change, deps = {}) {
  const request = deps.request || sapRequest;
  const [companyCode, ...rest] = String(key).split("-");
  const srNo = rest.join("-");
  const path = drawdownRowPath(companyCode, srNo);
  for (let attempt = 1; ; attempt++) {
    const read = await request(service, "GET", path);
    if (read.status === 404) throw new DomainError(`SAP has no drawdown ${key}, so its portal workflow cannot be kept.`, 404);
    const etag = read.body?.["@odata.etag"];
    if (!ok(read) || !etag) throw new DomainError(`SAP did not return drawdown ${key} with an ETag (HTTP ${read.status}).`, 502);
    const next = await change(recordOf(read.body) || undefined);
    const res = await request(service, "PATCH", path, "", columnsOf(next), { "if-match": etag });
    if (ok(res)) return next;
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 412) throw new DomainError(`Drawdown ${key} was changed in SAP meanwhile. Refresh and try again.`, 409);
    throw new DomainError(`SAP did not take the portal workflow of drawdown ${key}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  }
}
