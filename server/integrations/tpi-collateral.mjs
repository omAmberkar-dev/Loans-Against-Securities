/*
 * The customer's demat account a sanction's collateral carries to TPI (human, 2026-11-02;
 * services/tpi-collateral.mjs builds the body). The call that sent the body to a "COLLATERAL"
 * URL is gone (2026-11-03): collateral pledging sends it, through tpi-pledging.mjs.
 *
 *   demat    the customer's request row in SAP (ZFS_SD_LASWEB, LasWebTP), joined by its
 *            BusinessPartner: its demat_id is the Demat ID, with dp_id, bo_id and depository
 *            (customer-requests.mjs DEMAT_COLUMNS). The row keeps the partner as SAP returned
 *            it, the application as T001 holds it (ALPHA, 10), so both forms are asked for.
 *            Newest row first; the first with a Demat ID is the customer's
 */
import { alphaIn, alphaOut } from "./sap/alpha.mjs";
import { DEMAT_COLUMNS, listRequests } from "./sap/customer-requests.mjs";

const text = (v) => String(v ?? "").trim();
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

/* The customer's demat account: { dematId, dpId, boId, depository, requestId }, or null when no
   request row of the partner holds a Demat ID. A failed read throws (customer-requests.mjs). */
export async function readCustomerDemat(service, partner) {
  const bp = text(partner);
  if (!bp) return null;
  const forms = [...new Set([alphaOut(bp), alphaIn(bp, 10)])];
  const where = forms.length > 1 ? `(${forms.map((f) => `BusinessPartner eq ${lit(f)}`).join(" or ")})` : `BusinessPartner eq ${lit(forms[0])}`;
  const { rows } = await listRequests(service, { where, top: 20 });
  const row = rows.find((r) => text(r[DEMAT_COLUMNS.dematId]));
  if (!row) return null;
  return {
    ...Object.fromEntries(Object.entries(DEMAT_COLUMNS).map(([field, column]) => [field, text(row[column])])),
    requestId: text(row.RequestID),
  };
}
