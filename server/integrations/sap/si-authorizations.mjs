/*
 * The customer's standing-instruction authorizations, the BP's "SI: Authorizations" tab (SAP
 * table VTBSTA3): every customer LAS creates is authorized for Securities and Money Market in
 * its company code (human, 2026-10-28). Through ZFS_SB_BPSIAUTH_O4_API (registry key
 * "bpSiAuth"), static action BpSiAuth/SetAuthorization { BusinessPartner, CompanyCode,
 * ContractType }, one call per contract type. SAP skips a pair the partner already has, so
 * asking again after a lost answer or a failed approval adds nothing twice.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

/* VTBSTA3 contract types (domain RANTYP) and their names on the BP screen. */
export const SI_CONTRACT_TYPES = { 2: "Securities", 5: "Money Market" };
const ACTION = "BpSiAuth/com.sap.gateway.srvd_a2x.zfs_sd_bpsiauth.v0001.SetAuthorization";

/* Authorizes `partner` for every SI_CONTRACT_TYPES entry in `companyCode`, or throws naming
   the first one SAP refused. Returns { authorized: [names] }. */
export async function ensureSiAuthorizations(service, partner, companyCode) {
  const bp = String(partner ?? "").trim();
  if (!bp) throw new DomainError("No business partner to give its SI authorizations to.");
  for (const [type, name] of Object.entries(SI_CONTRACT_TYPES)) {
    const res = await sapRequest(service, "POST", ACTION, "", { BusinessPartner: bp, CompanyCode: companyCode, ContractType: type });
    if (res.status >= 200 && res.status < 300) continue;
    const why = res.status === 502 ? `SAP could not be reached. ${odataErrorMessage(res.body)}` : odataErrorMessage(res.body, `HTTP ${res.status}.`);
    throw new DomainError(
      `Business partner ${bp} exists in SAP, but SAP did not authorize it for ${name} in company code ${companyCode}: ${why} Nothing was approved; Approve again (the same partner is used).`,
      res.status === 502 ? 503 : 502,
    );
  }
  return { authorized: Object.values(SI_CONTRACT_TYPES) };
}
