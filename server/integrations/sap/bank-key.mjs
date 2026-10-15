/*
 * The SAP bank key a customer's bank row refers to. A business partner's bank row
 * (to_BusinessPartnerBank, BankNumber = the IFSC) can only point at a bank key that exists, so
 * the key is looked up and, when missing, created from the bank and branch names, in country IN.
 * This is the vendor app's own ensure_bank_key (backend/app/sap.py) against the same custom bank
 * master service (zfs_sd_bankmaster, registry key "bankMaster"). A failed lookup is an error,
 * never "the key does not exist".
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

const COUNTRY = "IN";
const keyPath = (ifsc) => `BankMaster(BankCountry='${COUNTRY}',BankInternalID='${String(ifsc).replace(/'/g, "''")}')`;

async function exists(service, ifsc) {
  const res = await sapRequest(service, "GET", keyPath(ifsc));
  if (res.status === 404) return false;
  if (res.status !== 200)
    throw new DomainError(`Could not look up bank key ${ifsc} in SAP: ${odataErrorMessage(res.body)}`, 503);
  return true;
}

/** Makes sure the bank key exists. Returns true if it was created, false if it was already there. */
export async function ensureBankKey(service, ifsc, bankName, branchName) {
  if (await exists(service, ifsc)) return false;
  const res = await sapRequest(service, "POST", "BankMaster", "", {
    BankCountry: COUNTRY,
    BankInternalID: ifsc,
    Bank: ifsc,
    BankName: String(bankName ?? "").trim(),
    BankBranch: String(branchName ?? "").trim(),
  });
  if (res.status >= 200 && res.status < 300) return true;
  // Someone may have created the same key between the read and the POST: that is the outcome wanted.
  try {
    if (await exists(service, ifsc)) return false;
  } catch {
    // fall through to the refusal below
  }
  throw new DomainError(`SAP rejected the bank key ${ifsc}: ${odataErrorMessage(res.body)}`);
}
