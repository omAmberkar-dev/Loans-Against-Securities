/*
 * The Create Receipt form's pick lists, from the lists the application already reads
 * (nothing is hardcoded and no new endpoint is added):
 *
 *   Company Code   /api/sap/company-codes (companyCodeSet: Companycode, Companyname)
 *   Customer       /api/sap/business-partners (businessPartnerSet) — names; the
 *                  customers offered are those with an eligible sanction in the company
 *   Sanction       /api/sanctions (T001 through LasSanction): CompanyCode, CustomerCode
 *                  (BusinessPartner), SanctionNumber, Status
 *   Disbursement   /api/sap/drawdowns (LasDrawdown joined to its LAS request): companyCode,
 *                  businessPartner, sanctionNo, srNo, status
 *
 * Eligibility (the status each list actually exposes, checked 2026-10-12):
 *   Company Code, Customer  no status property in companyCodeSet or businessPartnerSet:
 *                  nothing to filter on — VERIFY REQUIRED if SAP adds one.
 *   Sanction       Status "02" (approved), as the Drawdown workbench's facilities, and
 *                  an owning LAS application (ApplicationId): a receipt is allocated on
 *                  that application's loans and dues, so a sanction without one cannot
 *                  take a receipt.
 *   Disbursement   an approved drawdown (status "Approved": SAP's "02" through statusText,
 *                  or LAS's own decision while LasDrawdown has no status property)
 *                  with its LAS request (proposalId) — VERIFY REQUIRED: LasDrawdown's
 *                  status property was removed on 2026-10-08.
 *
 * Dependencies: Company Code → Customer → Sanction → Disbursement; each is restricted to
 * the parent's choice using the records' own CompanyCode / BusinessPartner / SanctionNo.
 * Technical identifiers are kept exactly as SAP holds them; a SAP number's leading zeros
 * are only ignored when two numbers are compared.
 */
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
export const sameNumber = (a, b) => unpadded(a) === unpadded(b);

/* Approved sanctions that a LAS application owns. */
export function eligibleSanctions(records = []) {
  return records
    .filter((r) => r.Status === "02" && r.ApplicationId && String(r.SanctionNumber ?? "").trim())
    .map((r) => ({
      value: String(r.SanctionNumber).trim(),
      companyCode: r.CompanyCode,
      customer: r.BusinessPartner,
      customerName: r.BusinessPartnerDescription || "",
      currency: r.Currency || "",
      label: `${String(r.SanctionNumber).trim()} · ${r.SanctionName || r.LAN || r.ApplicationId}`,
    }));
}

/* Approved drawdowns that a LAS request owns. */
export function eligibleDisbursements(records = []) {
  return records
    .filter((d) => d.status === "Approved" && d.proposalId)
    .map((d) => ({
      value: d.id,
      companyCode: d.companyCode,
      customer: d.businessPartner,
      sanctionNo: String(d.sanctionNo ?? "").trim(),
      transactionNo: String(d.transactionNo ?? "").trim(),
      currency: d.currency || "INR",
      label: `${d.srNo || d.id}${d.amount != null ? ` · ₹${Number(d.amount).toLocaleString("en-IN")}` : ""}`,
    }));
}

export const companyOptions = (companies = []) =>
  companies.map((c) => ({ value: c.code, label: c.name ? `${c.code} – ${c.name}` : c.code }));

/* The partners with an eligible sanction in the company, named from SAP's partner list. */
export function customerOptions(partners = [], sanctions = [], companyCode = "") {
  if (!companyCode) return [];
  const named = new Map(partners.map((p) => [unpadded(p.partner), p]));
  const seen = new Map();
  for (const s of sanctions) {
    if (s.companyCode !== companyCode || seen.has(unpadded(s.customer))) continue;
    const p = named.get(unpadded(s.customer));
    seen.set(unpadded(s.customer), {
      // The code the sanction carries: the one the receipt is submitted with.
      value: s.customer,
      label: `${s.customer} – ${p?.name || s.customerName || "(no name)"}`,
    });
  }
  return [...seen.values()];
}

export const sanctionOptions = (sanctions = [], companyCode = "", customer = "") =>
  !companyCode || !customer
    ? []
    : sanctions.filter((s) => s.companyCode === companyCode && sameNumber(s.customer, customer));

export const disbursementOptions = (disbursements = [], companyCode = "", sanctionNo = "") =>
  !companyCode || !sanctionNo
    ? []
    : disbursements.filter((d) => d.companyCode === companyCode && d.sanctionNo === sanctionNo);

export const customerDisbursementOptions = (disbursements = [], companyCode = "", customer = "") =>
  !companyCode || !customer
    ? []
    : disbursements.filter(
        (d) => d.companyCode === companyCode && sameNumber(d.customer, customer),
      );

/* A parent's change: each child choice is kept only while it is still on offer, the
   parents first, so clearing a customer clears its sanction and that its disbursement. */
export function reconcile(form, { partners, sanctions, disbursements }) {
  const out = { ...form };
  if (out.customer && !customerOptions(partners, sanctions, out.companyCode).some((o) => sameNumber(o.value, out.customer)))
    out.customer = "";
  if (out.sanctionNo && !sanctionOptions(sanctions, out.companyCode, out.customer).some((o) => o.value === out.sanctionNo))
    out.sanctionNo = "";
  if (out.disbursement && !disbursementOptions(disbursements, out.companyCode, out.sanctionNo).some((o) => o.value === out.disbursement))
    out.disbursement = "";
  return out;
}
