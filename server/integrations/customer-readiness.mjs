/*
 * A customer's Demat and Bank details before LAS goes on (human, 2026-11-20): the Demat details before a sanction is
 * created, the Bank account details before a drawdown is requested, for a customer from the portal and one raised in
 * LAS alike. The details are the customer's T009 row (ZFS_LAS_WEB_T009, LasWebTP: one per business partner, written at
 * onboarding), so that is what is read and, when the maker completes them, updated (rules: services/customer-readiness-rules.mjs).
 *
 *   readiness(partner, kind)                 { found, requestId, missing: [{ key, label }] }
 *   assertReady(partner, kind)               throws 409 { details: { code, kind, partner, missing } } naming what is missing
 *   completeDetails(partner, kind, values, by)   writes the missing values to the row; { filled, missing }
 *
 * A customer with no T009 row (created in SAP outside LAS) has nothing LAS can read or update: it is not held back.
 * No lasWeb service configured: nothing is checked.
 */
import { DomainError } from "../services/index.mjs";
import { MISSING_CODE, READINESS, missingFields, missingMessage } from "../services/customer-readiness-rules.mjs";
import { fillMissingColumns, listRequests } from "./sap/customer-requests.mjs";
import { optionalSapService } from "./sap/customer.mjs";

/* The partner number, as SAP numbers it or as a screen shows it ("700000790 – NAME"), without leading zeros. */
const unpad = (v) => (String(v ?? "").trim().match(/^\d+/)?.[0] || "").replace(/^0+(?=\d)/, "");
const kindOf = (kind) => {
  if (!READINESS[kind]) throw new DomainError("kind: demat or bank.");
  return kind;
};

async function rowOf(service, partner) {
  const bp = unpad(partner);
  if (!/^\d{1,10}$/.test(bp)) throw new DomainError("Enter the customer's business partner number.", 400);
  const { rows } = await listRequests(service, { where: `BusinessPartner eq '${bp.replace(/'/g, "''")}'`, top: 5 });
  return rows.find((r) => unpad(r.BusinessPartner) === bp) || null;
}

export async function readiness(partner, kind, { service = optionalSapService("lasWeb") } = {}) {
  kindOf(kind);
  if (!service) return { found: false, requestId: "", missing: [] };
  const row = await rowOf(service, partner);
  if (!row) return { found: false, requestId: "", missing: [] };
  return { found: true, requestId: String(row.RequestID ?? "").trim(), missing: missingFields(kind, row) };
}

export async function assertReady(partner, kind, deps) {
  const { missing } = await readiness(partner, kind, deps);
  if (missing.length)
    throw new DomainError(missingMessage(kind, missing), 409, { details: { code: MISSING_CODE, kind, partner: unpad(partner), missing } });
}

/* `values`: { key: value } for the fields of `kind`; only the ones the row holds empty are written. */
export async function completeDetails(partner, kind, values, by, { service = optionalSapService("lasWeb") } = {}) {
  kindOf(kind);
  if (!service) throw new DomainError("The customer table (lasWeb) is not configured in SAP, so the details cannot be saved.", 503);
  const row = await rowOf(service, partner);
  if (!row) throw new DomainError(`Customer ${unpad(partner)} has no record in the customer table, so there is nothing to update here.`, 404);
  const patch = {};
  for (const f of READINESS[kind].fields) {
    const given = values?.[f.key];
    if (given === undefined || given === null || String(given).trim() === "") continue;
    const value = f.clean(given);
    const problem = f.check(value);
    if (problem) throw new DomainError(`${f.label}: ${problem}`, 400, { field: f.key });
    patch[f.column] = value;
  }
  const { row: saved, filled } = await fillMissingColumns(service, row, patch, by);
  return { filled, missing: missingFields(kind, saved) };
}
