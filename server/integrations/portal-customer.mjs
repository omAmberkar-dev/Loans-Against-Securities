/*
 * The SAP customer of a Customer Onboarding portal application (human, 2026-10-27): the
 * portal's own approve only marks the application approved on the portal, so the checker's
 * Approve in LAS first creates the business partner in SAP, the same way an approved LAS
 * customer request does (sap/customer.mjs createCustomerForRequest: roles, company code,
 * bank key, identifications), and only then approves it on the portal.
 *
 * The partner carries PORTAL-<application id> in BusinessPartnerIDByExtSystem, so it is found
 * again by that id: an Approve repeated after a failure, or Create SAP Customer on an
 * application approved before this, reuses the partner rather than making a second one. The
 * portal has no field LAS can write the partner number to, so LAS looks it up the same way.
 */
import { DomainError } from "../services/index.mjs";
import { createCustomerForRequest, findByExternalId, sapCustomerService } from "./sap/customer.mjs";

export const portalCustomerId = (appId) => `PORTAL-${appId}`;
const str = (v) => String(v ?? "").trim();

/* An Indian mobile number as LAS files it: 10 digits, +91 implied. */
function mobile(value) {
  const digits = str(value).replace(/\D/g, "");
  const ten = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  if (!/^[6-9]\d{9}$/.test(ten))
    throw new DomainError(`The application's contact number "${str(value)}" is not an Indian mobile number, which SAP's customer needs. Return it to the customer to correct.`);
  return ten;
}

/* The portal application as the customer request createCustomerForRequest takes. The portal's
   type is free text ("Private limited company"); only an individual or a proprietor is a person. */
export function requestFromApplication(app) {
  const d = app.details || {};
  return {
    id: portalCustomerId(app.id),
    values: {
      vendorLegalName: str(d.vendor_legal_name || app.legal_name),
      vendorType: /individual|proprietor/i.test(str(d.vendor_type)) ? "Individual" : "Organization",
      pan: str(d.pan || app.pan).toUpperCase(),
      gstin: str(d.gstin || app.gstin).toUpperCase(),
      vendorEmail: str(d.email || app.email),
      vendorPhone: mobile(d.contact_no),
      vendorPhoneCode: "+91",
      registeredAddress1: str(d.street),
      registeredCity: str(d.city || d.district),
      registeredState: str(d.region),
      registeredPostalCode: str(d.postal_code),
      registeredCountry: "India",
      yearEstablished: str(d.year_established),
      ifsc: str(d.ifsc_code),
      accountNumber: str(d.bank_account_no),
      accountHolderName: str(d.account_holder_name),
      bankName: str(d.bank_name),
      branchName: str(d.branch_name),
      cin: str(d.cin),
      registrationNumber: str(d.registration_number),
      aadhaar: str(d.aadhaar_no),
      udyamNumber: str(d.udyam_number),
    },
  };
}

/* Creates (or finds) the application's SAP customer: { sapCustomer, adopted }. */
export async function createSapCustomerForApplication(app, configPath) {
  const created = await createCustomerForRequest(requestFromApplication(app), configPath);
  if (!created?.sapCustomer) throw new DomainError("SAP did not return a business partner number for this application.", 502);
  return created;
}

/* The application's SAP customer number, or null when SAP has none. */
export async function findSapCustomerForApplication(appId, configPath) {
  const bp = await findByExternalId(portalCustomerId(appId), sapCustomerService(configPath));
  return bp ? String(bp) : null;
}
