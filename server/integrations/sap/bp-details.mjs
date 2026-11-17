/*
 * A business partner's details for its invoice (human, 2026-10-15): name, address and
 * GSTIN, from API_BUSINESS_PARTNER (service "bp"), as LAS's customer creation writes them
 * (customer.mjs buildCustomerPayload): the first address, the IN3 tax number. The region is
 * SAP's key (T005S); its state name comes from config/sap-regions.json, else the key.
 * Read 2026-10-15 on 700000461: Region "13", no tax numbers.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { loadRegions } from "./customer.mjs";

const text = (v) => String(v ?? "").trim();
const SELECT = [
  "BusinessPartner",
  "BusinessPartnerFullName",
  "OrganizationBPName1",
  // PORTAL-<id> on a customer created from the Customer Onboarding portal (portal-customer.mjs):
  // its communications go to the portal's Notification Center too (approval-mail.mjs).
  "BusinessPartnerIDByExtSystem",
  ...["StreetPrefixName", "HouseNumber", "StreetName", "District", "CityName", "PostalCode", "Region", "Country"].map((f) => `to_BusinessPartnerAddress/${f}`),
  "to_BusinessPartnerTax/BPTaxType",
  "to_BusinessPartnerTax/BPTaxNumber",
  // The customer's email, for its approval notices (approval-mail.mjs).
  "to_BusinessPartnerAddress/to_EmailAddress/EmailAddress",
  "to_BusinessPartnerAddress/to_EmailAddress/IsDefaultEmailAddress",
].join(",");

/* SAP's region key → the state's name (config/sap-regions.json), else the key itself. */
export function stateName(regionKey) {
  for (const [state, key] of loadRegions()) if (key === regionKey) return state.replace(/\b\w/g, (c) => c.toUpperCase());
  return regionKey;
}

export async function readCustomerDetails(service, partner) {
  const bp = text(partner).replace(/^0+(?=\d)/, "");
  if (!/^\d{1,10}$/.test(bp)) throw new DomainError("Enter the customer number.");
  const key = bp.padStart(10, "0");
  const res = await sapRequest(service, "GET", `A_BusinessPartner('${key}')`, `$expand=to_BusinessPartnerAddress/to_EmailAddress,to_BusinessPartnerTax&$select=${SELECT}&$format=json`);
  if (res.status === 404) throw new DomainError(`SAP has no business partner ${bp}.`, 404);
  if (res.status !== 200) throw new DomainError(`SAP could not read business partner ${bp}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  const d = res.body?.d || {};
  const a = (d.to_BusinessPartnerAddress?.results || [])[0] || {};
  const gst = (d.to_BusinessPartnerTax?.results || []).find((t) => text(t.BPTaxType) === "IN3");
  // The address's default email, else its first.
  const emails = (a.to_EmailAddress?.results || []).filter((e) => text(e.EmailAddress));
  const email = text((emails.find((e) => e.IsDefaultEmailAddress === true) || emails[0])?.EmailAddress);
  return {
    partner: bp,
    name: text(d.BusinessPartnerFullName) || text(d.OrganizationBPName1),
    address: [a.StreetPrefixName, a.HouseNumber, a.StreetName, a.District].map(text).filter((v) => v && v !== "NA").join(", "),
    city: text(a.CityName),
    state: text(a.Region) ? stateName(text(a.Region)) : "",
    postalCode: text(a.PostalCode),
    country: text(a.Country),
    gstin: text(gst?.BPTaxNumber),
    email,
    externalId: text(d.BusinessPartnerIDByExtSystem),
  };
}
