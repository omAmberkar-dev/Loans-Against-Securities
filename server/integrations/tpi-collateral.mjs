/*
 * The customer's demat account a sanction's collateral carries to TPI (human, 2026-11-02;
 * services/tpi-collateral.mjs builds the body). The call that sent the body to a "COLLATERAL"
 * URL is gone (2026-11-03): collateral pledging sends it, through tpi-pledging.mjs.
 *
 *   demat    the customer's request row in SAP (ZFS_SD_LASWEB, LasWebTP), joined by its
 *            BusinessPartner: its demat_id is the Demat ID, with dp_id, bo_id and depository
 *            (customer-requests.mjs DEMAT_COLUMNS). The row keeps the partner as SAP returned
 *            it, the application as T001 holds it (ALPHA, 10), so both forms are asked for.
 *            Newest row first; the first with a Demat ID is the customer's. A CDSL account
 *            is its 16-digit BO ID: a row with no demat_id but a bo_id carries that as the
 *            demat number (human, 2026-11-04: "we have all the details of the customer in T009")
 */
import { alphaIn, alphaOut } from "./sap/alpha.mjs";
import { DEMAT_COLUMNS, listRequests } from "./sap/customer-requests.mjs";
import { maskNumber } from "../services/identity-verification.mjs";

const text = (v) => String(v ?? "").trim();
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

/* A row's demat number: its Demat ID, else its BO ID (a CDSL account's demat number). */
const dematOfRow = (r) => text(r[DEMAT_COLUMNS.dematId]) || text(r[DEMAT_COLUMNS.boId]);

/* The partner's T009 rows, newest first; [] for no partner. */
async function partnerRows(service, partner) {
  const bp = text(partner);
  if (!bp) return [];
  const forms = [...new Set([alphaOut(bp), alphaIn(bp, 10)])];
  const where = forms.length > 1 ? `(${forms.map((f) => `BusinessPartner eq ${lit(f)}`).join(" or ")})` : `BusinessPartner eq ${lit(forms[0])}`;
  return (await listRequests(service, { where, top: 20 })).rows;
}

/*
 * The customer's identity numbers for the Sanction Dossier (human, 2026-11-19), masked here so the
 * full numbers never leave this function: { pan, aadhaar, udyamNumber, dematId, boId } as
 * maskNumber prints them (last 4 shown), with dpId and depository as they are (a participant's
 * id, not the customer's). From the newest T009 row with a PAN, the demat from the newest with
 * one (as readCustomerDemat). null when T009 has no row for the partner. A failed read throws.
 */
export async function readCustomerIdentity(service, partner) {
  const rows = await partnerRows(service, partner);
  if (!rows.length) return null;
  const row = rows.find((r) => text(r.Pan)) || rows[0];
  const demat = rows.find(dematOfRow) || row;
  const aadhaar = text(row.Aadhar).replace(/\s/g, "");
  return {
    pan: maskNumber(row.Pan),
    aadhaar: maskNumber(/^\d{12}$/.test(aadhaar) ? aadhaar.replace(/(\d{4})(?=\d)/g, "$1 ") : aadhaar),
    // The "UDYAM-" prefix is no secret: "UDYAM-XX-XX-XXX4567".
    udyamNumber: text(row.UdyamRegNo).replace(/^(UDYAM-)?(.*)$/i, (_, pre = "", rest) => pre + maskNumber(rest)),
    dematId: maskNumber(text(demat[DEMAT_COLUMNS.dematId])),
    boId: maskNumber(text(demat[DEMAT_COLUMNS.boId])),
    dpId: text(demat[DEMAT_COLUMNS.dpId]),
    depository: text(demat[DEMAT_COLUMNS.depository]),
  };
}

/*
 * The customer's demat account: { dematId, dpId, boId, depository, requestId }. null when T009 has
 * no row for the partner; when it has rows but none with a demat number, the newest of them with
 * dematId "" (and `requests`: every row's RequestID), so the refusal can name them. A failed read
 * throws (customer-requests.mjs).
 */
export async function readCustomerDemat(service, partner) {
  const rows = await partnerRows(service, partner);
  if (!rows.length) return null;
  const row = rows.find(dematOfRow) || rows[0];
  return {
    ...Object.fromEntries(Object.entries(DEMAT_COLUMNS).map(([field, column]) => [field, text(row[column])])),
    dematId: dematOfRow(row),
    requestId: text(row.RequestID),
    requests: rows.map((r) => text(r.RequestID)).filter(Boolean),
  };
}
