/*
 * Which SAP business partners hold a PAN (human, 2026-11-20: "the User with same pan is not allowed to register ... it
 * is checked against the existing user in the SAP and then only next steps allowed"). The Customer Onboarding portal
 * asks this before a customer may go on with a PAN (GET /api/customer-portal/pan-check).
 *
 * A partner's PAN is its IN2 tax number (customer.mjs buildCustomerPayload writes it so), read from
 * API_BUSINESS_PARTNER's A_BusinessPartnerTaxNumber (service "bp"). Each match comes back with its
 * BusinessPartnerIDByExtSystem, so the portal's own customer (PORTAL-<id>) can be told apart from someone else.
 * Read only.
 */
import { DomainError } from "../../services/index.mjs";
import { sapRequest } from "./client.mjs";
import { sapCustomerService, sapErrorMessage } from "./customer.mjs";

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const text = (v) => String(v ?? "").trim();

export const normalisePan = (pan) => text(pan).toUpperCase();

/* [{ partner, externalId }] for every business partner whose PAN (IN2) is `pan`; [] when none. */
export async function partnersWithPan(pan, service = sapCustomerService()) {
  const value = normalisePan(pan);
  if (!PAN_PATTERN.test(value)) throw new DomainError("Enter a valid PAN.");
  const taxes = await sapRequest(
    service,
    "GET",
    "A_BusinessPartnerTaxNumber",
    `$filter=BPTaxType eq 'IN2' and BPTaxNumber eq '${value}'&$select=BusinessPartner&$top=20&$format=json`,
  );
  if (taxes.status !== 200)
    throw new DomainError(`SAP could not be asked which customers hold this PAN: ${sapErrorMessage(taxes.body, `HTTP ${taxes.status}.`)}`, 503);
  const partners = [...new Set((taxes.body?.d?.results ?? []).map((r) => text(r.BusinessPartner)).filter(Boolean))];
  if (!partners.length) return [];

  const filter = partners.map((p) => `BusinessPartner eq '${p.replace(/'/g, "''")}'`).join(" or ");
  const bps = await sapRequest(service, "GET", "A_BusinessPartner", `$filter=${filter}&$select=BusinessPartner,BusinessPartnerIDByExtSystem&$format=json`);
  if (bps.status !== 200)
    throw new DomainError(`SAP could not read the customers holding this PAN: ${sapErrorMessage(bps.body, `HTTP ${bps.status}.`)}`, 503);
  const ext = new Map((bps.body?.d?.results ?? []).map((r) => [text(r.BusinessPartner), text(r.BusinessPartnerIDByExtSystem)]));
  return partners.map((partner) => ({ partner, externalId: ext.get(partner) || "" }));
}
