/*
 * The signatory of an agreement: who signs it and the WhatsApp number their one-time code goes to (contract v2,
 * list item `signatory`). SAP's business partner has no mobile or designation, so it is the customer's own
 * contact on the portal (confirmed with the portal, 2026-11-18): the WhatsApp-verified registration number
 * (details.contact_no) and the contact person (details.name). The portal has no designation: "Proprietor" for
 * an individual or sole proprietor, else "Authorised Signatory". The mobile is never logged.
 *
 * The portal application id IS the portal customer id (PORTAL-<id> in SAP). Read through portal.mjs
 * getApplication, kept for a minute per customer so a list call does not read the portal every time.
 * Unreadable or without a number: null, and the portal then says the agreement cannot be signed yet.
 */
import { getApplication } from "./portal.mjs";
import { portalIdOfPartner } from "./portal-customer-id.mjs";

const text = (v) => String(v ?? "").trim();
const TTL = 60000;
const cache = new Map();

/* A mobile as the contract gives it: { dialCode, number } (10 digits, +91 implied, as LAS files it). */
export function mobileOf(value) {
  const digits = text(value).replace(/\D/g, "");
  const ten = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? { dialCode: "+91", number: ten } : null;
}

export async function signatoryOf(p, { customerId, now = Date.now(), read = getApplication } = {}) {
  const id = text(customerId || (await portalIdOfPartner({ partner: p?.partner, externalId: p?.externalId })));
  if (!id) return null;
  const hit = cache.get(id);
  if (hit && now - hit.at < TTL) return hit.value;
  let value = null;
  try {
    const app = await read(id);
    const d = app?.details || {};
    const mobile = mobileOf(d.contact_no || app?.contact_no);
    if (mobile)
      value = {
        // details.name is the contact person; the company name only as a last resort. The portal has no designation field.
        name: text(d.name || d.vendor_legal_name || app?.legal_name),
        designation: text(d.designation) || (/individual|proprietor/i.test(text(d.vendor_type)) ? "Proprietor" : "Authorised Signatory"),
        mobile,
      };
  } catch (e) {
    console.error(`PORTAL_SIGNATORY_UNREAD customer=${id}: ${e.message}`);
    return null; // not cached: the next list tries again
  }
  cache.set(id, { at: now, value });
  return value;
}
export const clearSignatoryCache = () => cache.clear();
