/*
 * The business partner's roles (human, 2026-10-27): a customer LAS creates carries the roles
 * LAS's working customer 700000461 has, FLCU00 (FI customer), TR0150 and TR0151 (Treasury)
 * and CMMF03, read from SAP on 2026-10-27. SAP's TRM deals, which the checker's Approve makes
 * with the borrower (a security deal per collateral line, then the facility), need TR0151:
 * without it SAP refuses with "Business partner … does not exist in role TR0151". A customer
 * onboarded before this has FLCU00 only, so the Approve first adds the roles it lacks:
 * TR0151 must be added or nothing is approved; the others are added when SAP takes them, and
 * a refusal of one of those is logged, never a reason to stop the approval.
 * Through API_BUSINESS_PARTNER (OData V2): to_BusinessPartnerRole read, A_BusinessPartnerRole
 * create.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const TREASURY_ROLE = "TR0151";
/* FI Supplier (human, 2026-11-13): SAP pays a drawdown out (23E / 23F) to the borrower as a
   supplier ("Business partner … does not exist in role FLVN00 - FI Supplier"), so a new customer
   is a supplier too, with its company-code data (customer.mjs SUPPLIER_COMPANY). */
export const SUPPLIER_ROLE = "FLVN00";
/* Every role a new customer is created with, as 700000461 has them, and FI Supplier. */
export const CUSTOMER_ROLES = ["FLCU00", "TR0150", TREASURY_ROLE, "CMMF03", SUPPLIER_ROLE];
/* The roles the Approve adds to a borrower that lacks them; TREASURY_ROLE is required. The FI
   roles are not among them: each needs its company-code data, given when the customer is made. */
const DEAL_ROLES = CUSTOMER_ROLES.filter((r) => r !== "FLCU00" && r !== SUPPLIER_ROLE);
const quote = (v) => String(v).replace(/'/g, "''");

/* The partner's roles as SAP holds them. */
export async function readRoles(service, partner) {
  const res = await sapRequest(service, "GET", `A_BusinessPartner('${quote(partner)}')/to_BusinessPartnerRole`, "$select=BusinessPartnerRole");
  if (res.status === 502) throw new DomainError(`SAP could not be reached, so business partner ${partner}'s roles could not be read. ${odataErrorMessage(res.body)}`, 503);
  if (res.status !== 200)
    throw new DomainError(`SAP refused to read business partner ${partner}'s roles: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  return (res.body?.d?.results || []).map((r) => String(r.BusinessPartnerRole ?? "").trim());
}

/* Gives the partner the deal roles it has not got. Returns { added: [roles] }. Asking again
   after a lost answer is safe: the roles are read first. */
export async function ensureTreasuryRole(service, partner) {
  const bp = String(partner ?? "").trim();
  if (!bp) throw new DomainError(`No business partner to give SAP's Treasury role (${TREASURY_ROLE}) to.`);
  const has = await readRoles(service, bp);
  const added = [];
  for (const role of DEAL_ROLES.filter((r) => !has.includes(r))) {
    const res = await sapRequest(service, "POST", "A_BusinessPartnerRole", "", { BusinessPartner: bp, BusinessPartnerRole: role });
    if (res.status === 201 || res.status === 200) {
      added.push(role);
      continue;
    }
    const why = res.status === 502 ? `SAP could not be reached. ${odataErrorMessage(res.body)}` : odataErrorMessage(res.body, `HTTP ${res.status}.`);
    if (role !== TREASURY_ROLE) {
      console.error(`SAP_BP_ROLE_FAILED bp=${bp} role=${role}: ${why}`);
      continue;
    }
    throw new DomainError(
      `Business partner ${bp} has no Treasury role (${TREASURY_ROLE}), which SAP needs for its security deals and facility, and SAP did not add it: ${why} Nothing was approved; Approve again.`,
      res.status === 502 ? 503 : 502,
    );
  }
  return { added };
}
