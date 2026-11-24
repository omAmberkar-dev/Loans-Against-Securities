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
 *
 * The approved customer is also kept in T009 (human, 2026-10-28): LAS's customer table, the
 * service ZFS_SD_LASWEB (LasWebTP, registry key "lasWeb"), where LAS's own customer requests
 * are. One row per partner, written as LAS writes an approved request (customer-requests.mjs:
 * createRequest, then markApproved with the partner and status 02), CreatedBy PORTAL. A row
 * already holding the partner is the row: it is never written twice.
 */
import { DomainError } from "../services/index.mjs";
import { createCustomerForRequest, findByExternalId, optionalSapService, sapCustomerService, sapService } from "./sap/customer.mjs";
import { makeCustomerDocumentStore } from "./sap/customer-documents.mjs";
import { createRequest, fillMissingDematDetails, listRequests, markApproved } from "./sap/customer-requests.mjs";
import { replaceKeyIndividuals } from "./sap/key-individuals.mjs";
import { legalEntityTypeOf } from "../services/vendor-request-rules.mjs";
import { normalizePan, roleOf } from "../services/key-individuals-rules.mjs";
import { holderProblem, resolveInboundHolder } from "../services/document-checklist.mjs";
import { isKnownType, sapCodeOf, typeIdOfSap } from "../services/document-requirements.mjs";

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

/* The portal application as the customer request createCustomerForRequest takes. The portal
   offers Individual or Organization (human, 2026-10-28); an application from before that may
   hold an older type ("Private limited company"), where only a proprietor is a person. */
/* The portal's key_individuals (docs/KEY-INDIVIDUALS-GUIDE.md, B8; additive and optional) as the rows LAS saves, with the PANs the
   portal says are verified (its calls are authenticated, so its word counts, by row and PAN; a browser's never does).
   `aadhaar_masked` goes through only when the portal names it, so a portal without it erases nothing. Address in snake_case. */
export function keyIndividualsFromApplication(app) {
  const list = Array.isArray(app?.key_individuals) ? app.key_individuals : Array.isArray(app?.details?.key_individuals) ? app.details.key_individuals : [];
  const verified = {};
  const rows = list.map((k) => {
    const m = k?.mobile;
    const a = k?.address || {};
    const pan = normalizePan(k?.pan);
    if (k?.pan_verified === true && pan) verified[pan] = str(k.pan_verified_at) || new Date().toISOString();
    return {
      pan,
      name: str(k?.name),
      mobile: m && typeof m === "object" ? `${str(m.dialCode)}${str(m.number)}` : str(m),
      address: {
        addressLine1: str(a.address_line_1), addressLine2: str(a.address_line_2), addressLine3: str(a.address_line_3),
        district: str(a.district), city: str(a.city), state: str(a.state), pinCode: str(a.pin_code),
      },
      ...(str(k?.aadhaar_masked) ? { aadhaar: str(k.aadhaar_masked) } : {}),
    };
  });
  return { rows, verified };
}

export function requestFromApplication(app) {
  const d = app.details || {};
  return {
    id: portalCustomerId(app.id),
    values: {
      // The portal's legal entity type (one of LAS's list; an Individual has none); anything else is left blank, never guessed.
      legalEntityType: legalEntityTypeOf(d.legal_entity_type ?? app.legal_entity_type),
      vendorLegalName: str(d.vendor_legal_name || app.legal_name),
      vendorType: /individual|proprietor/i.test(str(d.vendor_type)) ? "Individual" : "Organization",
      msmeStatus: str(d.msme_status) || "Not registered",
      currency: str(d.currency) || "INR",
      assignedRm: str(d.assigned_rm),
      dematId: str(d.demat_id),
      dpId: str(d.dp_id),
      boId: str(d.bo_id),
      depository: str(d.depository),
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

/* Who T009 names as the maker of a row from the portal (CreatedBy, 12 characters). */
export const PORTAL_MAKER = "PORTAL";
/* The T009 Demat columns as the screens name them. */
const DEMAT_LABELS = { demat_id: "Demat ID", dp_id: "DP ID", bo_id: "BO ID", depository: "Depository" };

/* The application's customer in T009 with its SAP partner, approved: the row there, or a new
   one (created, then marked approved with the partner). Missing Demat details are filled on an
   existing row from the portal, without replacing values SAP already holds; when the row holds a
   different demat account, nothing is filled and `dematConflicts` names the fields that differ. */
export async function recordInT009(app, sapCustomer, approvedBy, configPath) {
  const service = sapService("lasWeb", configPath);
  const bp = str(sapCustomer);
  const { rows } = await listRequests(service, { where: `BusinessPartner eq '${bp.replace(/'/g, "''")}'`, top: 1 });
  const values = requestFromApplication(app).values;
  const people = keyIndividualsFromApplication(app);
  /* The portal's key individuals, saved in SAP for the request; a refusal never fails the customer (it is logged and told). */
  const savePeople = async (requestId) => {
    if (!people.rows.length || !roleOf(values.vendorType === "Organization" ? values.legalEntityType : "")) return {};
    try {
      await replaceKeyIndividuals(sapService("lasKeyInd", configPath), requestId, values.legalEntityType, people.rows, { by: PORTAL_MAKER, verified: people.verified });
      return {};
    } catch (e) {
      console.error(`PORTAL_KEY_INDIVIDUALS_NOT_SAVED application ${app.id} request ${requestId}: ${e.message}`);
      return { keyIndividualsError: e.message };
    }
  };
  if (rows[0]) {
    const { conflicts } = await fillMissingDematDetails(service, rows[0], values, approvedBy);
    if (conflicts.length)
      console.warn(`PORTAL_DEMAT_KEPT application ${app.id}: T009 request ${str(rows[0].RequestID)} already holds a different ${conflicts.join(", ")}; LAS kept its own values.`);
    return { requestId: str(rows[0].RequestID), adopted: true, ...(conflicts.length && { dematConflicts: conflicts.map((c) => DEMAT_LABELS[c]) }), ...(await savePeople(str(rows[0].RequestID))) };
  }
  const created = await createRequest(service, values, PORTAL_MAKER);
  try {
    const approved = await markApproved(service, created.id, { etag: created.etag, businessPartner: bp, approvedBy });
    return { requestId: str(approved.id || created.id), adopted: false, ...(await savePeople(str(approved.id || created.id))) };
  } catch (e) {
    throw new DomainError(`T009 request ${created.id} was saved for SAP customer ${bp} but not marked approved: ${e.message}`, e.status || 502);
  }
}

/*
 * The application's documents into SAP (human, 2026-11-20): the portal pushes each file to LAS
 * (workspace/portal-document-store.mjs), or carries it with the application (content_base64), and at the checker's
 * Approve LAS stores it in DMS and links it in T017 to the customer's T009 request, as a file uploaded in LAS, then
 * deletes the held copies. Nothing is kept in blob storage. The request is already approved by then, so
 * the usual "documents are locked" check is skipped for this one write. A file already linked (same type and file
 * name) is skipped, so an Approve repeated after a failure stores nothing twice.
 * Returns { stored, skipped } (counts). deps: { services, store, root } for the tests.
 */
// Not imported from portal.mjs: that module reads the portal key from the environment as it loads.
const documentsOf = (app) => (Array.isArray(app?.documents) ? app.documents : []);
const norm = (v) => str(v).toLowerCase().replace(/[^a-z0-9]/g, "");
const PORTAL_TO_SAP_TYPE = { pan: "D01", aadhaar: "D02", gstin: "D03", bank: "D04", cin: "D05", other: "D06" };
const portalStore = makeCustomerDocumentStore({ assertWritable: async () => {} });
export async function storeApplicationDocuments(app, requestId, username, deps = {}) {
  // The files the portal pushed and LAS holds (workspace/portal-document-store.mjs), else those the application
  // carries (content_base64). The application's own list is the list; the held one stands in when it has none.
  // Imported here: the store reads config.mjs, which reads the portal's key from the environment as it loads.
  const { clearHeld, readHeld, readHeldFile } = await import("../workspace/portal-document-store.mjs");
  const heldIndex = readHeld(app.id, deps.root).documents;
  const docs = documentsOf(app).length ? documentsOf(app) : heldIndex;
  if (!docs.length) return { stored: 0, skipped: 0 };
  const store = deps.store || portalStore;
  const services = deps.services || { documents: sapService("lasCustomerDoc"), dms: sapService("lasDms"), docTypes: sapService("lasDocTypes"), requests: sapService("lasWeb"), keyIndividuals: optionalSapService("lasKeyInd") };
  const { types } = await store.types(services);
  const held = await store.list(services, requestId);
  let stored = 0, skipped = 0;
  for (const doc of docs) {
    const name = str(doc.original_name);
    // The portal's own type keys (pan, aadhaar, …) as SAP's DMS category C67 codes (portal document_sync.py LAS_TYPES).
    const portalId = str(doc.doc_type ?? doc.type).toLowerCase();
    const sapCode = PORTAL_TO_SAP_TYPE[portalId];
    /* A shared type id (docs/KEY-INDIVIDUALS-GUIDE.md appendix: passport, partnership_deed, ...) is filed under its SAP type, D06
       where SAP has no code of its own, with its id and holder on the link. A holder outside the pattern is refused (422); a
       holder that fits no group files as "" with the type "other" and is logged, never rejected (B6). */
    const typeId = isKnownType(portalId) ? portalId : sapCode ? typeIdOfSap(sapCode) : "";
    const type = types.find((t) => t.code === str(doc.doc_type) || (typeId ? t.code === sapCodeOf(typeId) : false) || (sapCode && t.code === sapCode) || norm(t.label) === norm(doc.type) || norm(t.code) === norm(doc.type));
    if (!type) throw new DomainError(`The portal document "${name}" has type "${str(doc.type)}", which is not one of SAP's customer document types.`, 400);
    let fileTypeId = typeId || typeIdOfSap(type.code);
    let holder = "";
    if (str(doc.holder)) {
      const list = store.checklistOf ? (await store.checklistOf(services, requestId)).checklist : { typeGroups: [] };
      const resolved = resolveInboundHolder(doc.holder, fileTypeId, list);
      if (resolved.refused) throw new DomainError(`The portal document "${name}" has an invalid holder.`, 422);
      if (resolved.unmapped) console.warn(`PORTAL_DOCUMENT_HOLDER_UNMAPPED application ${app.id} document "${name}": holder ${str(doc.holder)} fits no group; filed as an other supporting document`);
      holder = resolved.holder;
      fileTypeId = resolved.typeId;
    }
    const file = readHeldFile(app.id, doc.id, deps.root);
    const bytes = file ? file.bytes : doc.content_base64 ? Buffer.from(doc.content_base64, "base64") : null;
    if (!bytes) throw new DomainError(`The portal did not send the file of "${name}".`, 400);
    if (held.some((h) => h.docType === type.code && h.fileName === name && (h.holder || "") === holder)) {
      skipped++;
      continue;
    }
    held.push(await store.upload(services, { requestId, ...(fileTypeId && isKnownType(fileTypeId) ? { typeId: fileTypeId } : { docType: type.code }), holder, fileName: name, size: bytes.length, content: bytes.toString("base64") }, username));
    stored++;
  }
  // Only now that every file is in SAP: a failure above leaves the held files for the retry.
  await clearHeld(app.id, deps.root);
  return { stored, skipped };
}
