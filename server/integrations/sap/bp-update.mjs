/*
 * An approved change of a customer's details, written to the customer's SAP business partner (API_BUSINESS_PARTNER, service
 * "bp", OData V2) so SAP's master data says what the customer's T009 row says (human, 2026-12-07: "T009 + Business Partner").
 *
 *   email                          A_AddressEmailAddress of the partner's first address (the default one)
 *   contact_no                     A_AddressPhoneNumber (mobile) of that address; "+91" taken off, as at creation
 *   bank_account_no, ifsc_code,    A_BusinessPartnerBank "0001", the row creation files (customer.mjs extrasPayload); a new IFSC
 *   account_holder_name            gets its bank key first (bank-key.mjs), as at creation
 *
 * Every other field lives only on the T009 row (contact person, title, currency, bank and branch names, demat) or is locked
 * for change requests (change-request-rules.mjs). Each write is a PATCH of one entity; a partner without that entity (no
 * address, no bank row) gets a POST. Returns the fields written. Every write is idempotent, so a failed approval is retried
 * by approving again.
 */
import { DomainError } from "../../services/index.mjs";
import { sapRequest } from "./client.mjs";
import { ensureBankKey } from "./bank-key.mjs";
import { sapCustomerService, sapErrorMessage, sapService } from "./customer.mjs";

const str = (v) => String(v ?? "").trim();
const q = (v) => `'${str(v).replace(/'/g, "''")}'`;
export const BP_FIELDS = ["email", "contact_no", "bank_account_no", "ifsc_code", "account_holder_name"];
const ok = (res) => res.status >= 200 && res.status < 300;
const mobileOf = (v) => str(v).replace(/^\+91/, "").replace(/\s/g, "");

function failed(what, res) {
  return new DomainError(`SAP refused to update the business partner's ${what}: ${sapErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
}

/* values: { field: new value } in the change request's keys; current: the T009 row (bank and branch names for a new IFSC). */
export async function updateBusinessPartner(partner, values, current = {}, deps = {}) {
  const bp = str(partner);
  if (!/^\d{1,10}$/.test(bp)) throw new DomainError("The customer has no business partner number.", 409);
  const service = deps.service || sapCustomerService();
  const request = deps.request || sapRequest;
  const has = (k) => values[k] !== undefined && str(values[k]) !== "";
  const written = [];

  if (has("email") || has("contact_no")) {
    const res = await request(service, "GET", "A_BusinessPartnerAddress", `$filter=BusinessPartner eq ${q(bp)}&$expand=to_EmailAddress,to_MobilePhoneNumber&$format=json`);
    if (!ok(res)) throw failed("address", res);
    const address = res.body?.d?.results?.[0];
    if (!address) throw new DomainError(`Business partner ${bp} has no address in SAP, so its email and mobile cannot be changed.`, 409);
    const aid = str(address.AddressID);
    if (has("email")) {
      const email = str(values.email).toLowerCase().slice(0, 241);
      const row = address.to_EmailAddress?.results?.[0];
      const r = row
        ? await request(service, "PATCH", `A_AddressEmailAddress(AddressID=${q(aid)},Person=${q(row.Person)},OrdinalNumber=${q(row.OrdinalNumber)})`, "", { EmailAddress: email })
        : await request(service, "POST", `A_BusinessPartnerAddress(BusinessPartner=${q(bp)},AddressID=${q(aid)})/to_EmailAddress`, "", { EmailAddress: email, IsDefaultEmailAddress: true });
      if (!ok(r)) throw failed("email", r);
      written.push("email");
    }
    if (has("contact_no")) {
      const phone = mobileOf(values.contact_no).slice(0, 30);
      const row = address.to_MobilePhoneNumber?.results?.[0];
      const r = row
        ? await request(service, "PATCH", `A_AddressPhoneNumber(AddressID=${q(aid)},Person=${q(row.Person)},OrdinalNumber=${q(row.OrdinalNumber)})`, "", { PhoneNumber: phone })
        : await request(service, "POST", `A_BusinessPartnerAddress(BusinessPartner=${q(bp)},AddressID=${q(aid)})/to_MobilePhoneNumber`, "", { DestinationLocationCountry: "IN", PhoneNumber: phone, IsDefaultPhoneNumber: true });
      if (!ok(r)) throw failed("mobile number", r);
      written.push("contact_no");
    }
  }

  if (has("bank_account_no") || has("ifsc_code") || has("account_holder_name")) {
    const ifsc = str(values.ifsc_code || current.Ifsc).toUpperCase();
    const patch = {
      ...(has("ifsc_code") && { BankNumber: ifsc, BankCountryKey: "IN" }),
      ...(has("bank_account_no") && { BankAccount: str(values.bank_account_no) }),
      ...(has("account_holder_name") && { BankAccountHolderName: str(values.account_holder_name).slice(0, 60) }),
    };
    if (has("ifsc_code")) await (deps.ensureBankKey || ensureBankKey)(deps.bankMaster || sapService("bankMaster"), ifsc, str(values.bank_name || current.BankName), str(values.branch_name || current.Branch));
    const path = `A_BusinessPartnerBank(BusinessPartner=${q(bp)},BankIdentification='0001')`;
    const read = await request(service, "GET", path, "$format=json");
    const r =
      read.status === 404
        ? await request(service, "POST", "A_BusinessPartnerBank", "", {
            BusinessPartner: bp,
            BankIdentification: "0001",
            BankCountryKey: "IN",
            BankNumber: ifsc,
            BankAccount: str(values.bank_account_no || current.AcNo),
            BankAccountHolderName: str(values.account_holder_name || current.AcName).slice(0, 60),
          })
        : ok(read)
          ? await request(service, "PATCH", path, "", patch)
          : read;
    if (!ok(r)) throw failed("bank account", r);
    written.push(...["bank_account_no", "ifsc_code", "account_holder_name"].filter(has));
  }
  return written;
}
