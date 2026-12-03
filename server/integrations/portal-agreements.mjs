/*
 * LAS Central's side of agreement signing with the Customer Onboarding portal (contract v2: the portal's
 * docs/LAS-AGREEMENT-INTEGRATION.md; human, 2026-11-18). LAS Central is the system of record: the PDFs are in
 * SAP DMS (ZFS_LAS_WEB_T015), the stage in T001, the signing evidence in T047 and the renewal requests in T048
 * (sap/agreement-store.mjs; the portal writes both, LAS reads them). There is no file store and no replay ledger any more. The portal reads from here:
 *
 *   listAgreements(customerId)                   the customer's agreements, newest first (v2 list item)
 *   issuedDocument / signedDocument              the PDFs, as stored, with their SHA-256
 *   signedFromSap(row)                           the customer signed: link the signed PDF, move the stage, start pledging (SAP events, T030)
 *
 * `customerId` is the portal's customer (vendor) id, a number; the customer is found by PORTAL-<id>
 * (portal-customer.mjs) and only their own agreements are visible: another's is agreement_not_found. A
 * refusal is an AgreementError: { status, code, message, field? } (the controller shapes the JSON).
 * An "agreement id" is <companyCode>-<srNo>-<version> (sanctionAgreement.js), URL-safe.
 */
import { localStamp } from "../services/index.mjs";
import { SANC_STAGE, agreementExpiry, agreementId, parseAgreementComments, parseAgreementId } from "../../src/utils/sanctionAgreement.js";
import { agreementReference } from "../../src/modals/details/agreementPdf.js";
import { agreementServices } from "./sap/customer.mjs";
import { agreementDaysOf, agreementFlowOn, readAgreement, recordSignature } from "./sap/sanction-agreement.mjs";
import { sanctionDocuments } from "./sap/sanction-documents.mjs";
import { readCustomerLoans, readProposalByKey } from "./customer-journey.mjs";
import { initiateAfterSignature } from "../controllers/pledging.controller.mjs";
import { sapService } from "./sap/customer.mjs";
import { readAgreementRecords } from "./sap/agreement-store.mjs";
import { signatoryOf } from "./portal-signatory.mjs";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
const metaOf = (d) => parseAgreementComments(d.comments);
/* The signed copy (D05) of `version` among the application's T015 rows, with its parsed Comments, or null. */
const signedCopy = (state, version) => {
  const d = state.docs.find((x) => x.docType === state.types.signed && metaOf(x).version === version);
  return d ? { ...d, ...metaOf(d) } : null;
};

export class AgreementError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    if (field) this.field = field;
  }
}
const notFound = () => new AgreementError(404, "agreement_not_found", "No such agreement for this customer.");

const customerIdOf = (v) => {
  const s = text(v);
  if (!/^\d{1,10}$/.test(s)) throw new AgreementError(422, "invalid_customer", "customer_id must be the portal's customer id (a number).", "customer_id");
  return s;
};
const idOf = (v) => {
  const s = text(v);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(s) || !parseAgreementId(s)) throw notFound();
  return s;
};

/* The customer's applications that have been offered an agreement (now or before). */
async function customerApplications(customerId) {
  const loans = await readCustomerLoans(customerId);
  if (!loans) return [];
  return loans.proposals.filter((p) => p.sancStage || p.checkerApprovedOn);
}

/* The application and its agreement state for `id`, only when it is this customer's. */
async function ownAgreement(customerId, id) {
  const key = parseAgreementId(idOf(id));
  if (!key) throw notFound();
  const services = agreementServices();
  if (!agreementFlowOn(services.lasSanction)) throw notFound();
  const p = (await customerApplications(customerId)).find((x) => x.companyCode === key.companyCode && unpad(x.sapSrNo) === key.srNo);
  if (!p) throw notFound();
  const state = await readAgreement(services, p);
  const offer = state.offers.find((o) => o.version === key.version);
  if (!offer) throw notFound();
  return { p, state, offer, signedDoc: signedCopy(state, key.version), key, services, id: agreementId(p.companyCode, p.sapSrNo, key.version) };
}

/* The same, found from the agreement id alone (the SAP event path: no customer number to start from). */
async function ownAgreementById(_customerId, id) {
  const key = parseAgreementId(idOf(id));
  if (!key) throw notFound();
  const services = agreementServices();
  if (!agreementFlowOn(services.lasSanction)) throw notFound();
  const p = await readProposalByKey(key.companyCode, key.srNo);
  if (!p) throw notFound();
  const state = await readAgreement(services, p);
  const offer = state.offers.find((o) => o.version === key.version);
  if (!offer) throw notFound();
  return { p, state, offer, signedDoc: signedCopy(state, key.version), key, services, id: agreementId(p.companyCode, p.sapSrNo, key.version) };
}

/* sent: on offer and not yet signed; signed: its signed copy is held; superseded: withdrawn, replaced, or past its last day. */
function statusOf({ p, state, offer, signedDoc }, today, days) {
  if (signedDoc) return "signed";
  if (offer.withdrawn || state.current?.version !== offer.version) return "superseded";
  if (p.sancStage !== SANC_STAGE.offered) return "superseded";
  const expires = agreementExpiry(p.checkerApprovedOn, days);
  return expires && today > expires ? "superseded" : "sent";
}

/* Whole months between two YYYY-MM-DD days: { years, months }, informational (contract: end_date drives expiry). */
export function tenureOf(start, end) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(start)),
    b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(end));
  if (!a || !b) return { years: 0, months: 0 };
  let months = (Number(b[1]) - Number(a[1])) * 12 + (Number(b[2]) - Number(a[2])) + (Number(b[3]) >= Number(a[3]) ? 0 : -1);
  months = Math.max(0, months);
  return { years: Math.floor(months / 12), months: months % 12 };
}

function itemOf(ctx, store, today, days, signatory) {
  const { p, offer, signedDoc, id } = ctx;
  const status = statusOf(ctx, today, days);
  const e = store.agreements[id] || {};
  const r = store.renewals[id];
  return {
    agreement_id: id,
    version: offer.version,
    reference: agreementReference(p.companyCode, p.sapSrNo, offer.version),
    status,
    issued_at: offer.createdOn || p.checkerApprovedOn || "",
    effective_date: p.startDate || "",
    end_date: p.endDate || "",
    tenure: tenureOf(p.startDate, p.endDate),
    issued_sha256: offer.sha256,
    document: { filename: offer.fileName, byte_size: Number(offer.size) || 0 },
    signatory: signatory || null,
    signature_blocks: offer.signatureBlock ? { customer: offer.signatureBlock } : null,
    signed: signedDoc
      ? { signed_at: e.signedAt || signedDoc.createdOn || "", signed_sha256: signedDoc.sha256, filename: signedDoc.fileName, byte_size: Number(signedDoc.size) || 0 }
      : null,
    renewal: r ? { state: r.state, requested_at: r.requestedAt || "" } : { state: "none", requested_at: "" },
  };
}

/* `{ items }`, newest first (by issue date, then version). */
export async function listAgreements(customerId, { today = localStamp().date, signatory = signatoryOf } = {}) {
  const customer = customerIdOf(customerId);
  const services = agreementServices();
  if (!agreementFlowOn(services.lasSanction)) return { items: [] };
  const applications = await customerApplications(customer);
  const days = agreementDaysOf(services.documents);
  // Signing evidence and renewal requests are T047/T048 in SAP (sap/agreement-store.mjs), read in one go for the whole list.
  const store = await readAgreementRecords(sapService("lasAgr"));
  const items = [];
  for (const p of applications) {
    const state = await readAgreement(services, p);
    for (const offer of state.offers) {
      const id = agreementId(p.companyCode, p.sapSrNo, offer.version);
      const ctx = { p, state, offer, signedDoc: signedCopy(state, offer.version), id };
      items.push({ item: itemOf(ctx, store, today, days, await signatory(p, { customerId: customer })), at: offer.createdOn || "" });
    }
  }
  items.sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : b.item.version - a.item.version));
  return { items: items.map((x) => x.item) };
}

/* The PDF as offered (`signed` false) or the signed copy: { fileName, bytes, sha256 }. */
async function documentOf(customerId, id, signed) {
  const customer = customerIdOf(customerId);
  const { p, offer, services, state, key } = await ownAgreement(customer, id);
  let doc = offer;
  if (signed) {
    doc = signedCopy(state, key.version);
    if (!doc) throw notFound();
  }
  const file = await sanctionDocuments.content(services, p.companyCode, p.sapSrNo, doc.docNumber);
  return { fileName: file.fileName, bytes: Buffer.from(file.bytes), sha256: doc.sha256 };
}
export const issuedDocument = (customerId, id) => documentOf(customerId, id, false);
export const signedDocument = (customerId, id) => documentOf(customerId, id, true);

/*
 * The signed agreement as the SAP path delivers it (no-database plan; sap/agreement-events.mjs): the portal wrote the customer's
 * signing row (T047) and put the signed PDF in DMS itself, and SAP wrote the event and consumed the OTP proof, so LAS does not check
 * the proof again and keeps no ledger. What it does is what signedEvent does after those checks: link the signed document in T015
 * (no upload), move the sanction to the signed stage, and start pledging. `row` is the T047 row (snake_case properties).
 * → { status: "done" | "duplicate" | "error", reason? }: "error" is a bad row (no signed document, not this offer, no longer open),
 *   logged and passed over by the reader; anything thrown is a failure to try again.
 */
export async function signedFromSap(row, { pledge = initiateAfterSignature, today = localStamp().date, owner = ownAgreementById, record = recordSignature } = {}) {
  const id = text(row.agreement_id);
  const doc = unpad(row.signed_doc_number);
  if (!doc) return { status: "error", reason: `agreement ${id} has no signed_doc_number, so the stage was not moved` };
  let ctx;
  try {
    ctx = await owner(text(row.customer_id), id);
  } catch (e) {
    if (e instanceof AgreementError && e.status === 404) return { status: "error", reason: `agreement ${id} was not found for customer ${text(row.customer_id)}` };
    throw e;
  }
  if (ctx.signedDoc) return { status: "duplicate" };
  if (statusOf(ctx, today, agreementDaysOf(ctx.services.documents)) !== "sent") return { status: "error", reason: `agreement ${id} is no longer open for signature` };
  if (text(row.issued_sha256).toLowerCase() !== ctx.offer.sha256) return { status: "error", reason: `agreement ${id}: issued_sha256 is not the offer on file (re-issued)` };
  try {
    await record(ctx.p, { existing: { docNumber: doc }, by: "PORTAL", originalSha256: ctx.offer.sha256, signedSha256: text(row.signed_sha256) }, ctx.services, { today });
  } catch (e) {
    // A refusal of the document itself (not a PDF, not the signed hash, expired) is a bad row; SAP or the network failing is retried.
    if (e.status >= 400 && e.status < 500) return { status: "error", reason: `agreement ${id}: ${e.message}` };
    throw e;
  }
  const pledging = await pledge({ ...ctx.p, sancStage: SANC_STAGE.signed });
  if (!pledging.initiated && !pledging.held) console.error(`SANCTION_AGREEMENT_PLEDGING_PENDING ${id}: ${pledging.error}`);
  console.log(`PORTAL_AGREEMENT_SIGNED_FROM_SAP ${id} pledging=${pledging.initiated || pledging.held ? "initiated" : "pending"}`);
  return { status: "done" };
}
