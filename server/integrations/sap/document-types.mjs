/*
 * The document types a customer request's supporting documents may be uploaded as: SAP's DMS
 * document types (ZFS_T_018, entity set DmsDocType) of DMS category C67 "Customer Documents"
 * (ZFS_T_017), through ZFS_SD_DMSCATEGORY (registry key "lasDocTypes"; the category is its
 * defaults.CustomerCategory). LAS keeps no list of its own: a type added or renamed in SAP shows
 * on the form without a code change. Read only: the tables are LMS customizing that other SAP
 * programs read, so LAS never changes them.
 *
 * IsRequired is not what LAS goes by (human, 2026-10-28: optional, whatever it says). The
 * mandatory types are the service's defaults.MandatoryDocTypes (human, 2026-11-11: D01 PAN card
 * and D02 Aadhaar card): `required` on those, and a request cannot be sent without them. Since
 * 2026-11-17 those two follow the customer type instead (customer-document-rules.mjs typesFor /
 * mandatoryCodesFor: an Individual's Aadhaar card, an Organization's PAN card).
 */
import { DomainError } from "../../services/index.mjs";
import { maxFiles } from "../../services/customer-document-rules.mjs";
import { readAll } from "./security-class.mjs";

const quote = (v) => String(v ?? "").replace(/'/g, "''");

/* The DMS category of the customer documents, from the service's defaults. */
export function customerCategory(service) {
  const category = String(service?.defaults?.CustomerCategory ?? "").trim();
  if (!category)
    throw new DomainError("No DMS category is configured for customer documents (lasDocTypes defaults.CustomerCategory in config/sap-services.json).", 503);
  return category;
}

/* The codes of the types a request must have a file of (defaults.MandatoryDocTypes); [] when none. */
export const mandatoryDocTypes = (service) =>
  (Array.isArray(service?.defaults?.MandatoryDocTypes) ? service.defaults.MandatoryDocTypes : []).map((c) => String(c).trim()).filter(Boolean);

/* A ZFS_T_018 row as the screens use it. ShortDescription is not shown: on DS4 every C67 type
   carries "LAS drawdown" there (seen 2026-10-28), which says nothing about the document. */
export const toType = (t, mandatory = []) => ({
  code: t.DocType,
  label: String(t.Description || "").trim() || t.DocType,
  hint: "",
  required: mandatory.includes(t.DocType),
  max: maxFiles(t.DocType),
});

/* { category, types }: the category's types, by code. */
export async function readCustomerDocumentTypes(service) {
  const category = customerCategory(service);
  const rows = await readAll(service, "DmsDocType", `$filter=${encodeURIComponent(`Category eq '${quote(category)}'`)}`, "customer document types");
  const mandatory = mandatoryDocTypes(service);
  return { category, types: rows.map((t) => toType(t, mandatory)).sort((a, b) => a.code.localeCompare(b.code)) };
}
