/*
 * LAS Central's side of agreement signing with the Customer Onboarding portal (contract v2: the portal's
 * docs/LAS-AGREEMENT-INTEGRATION.md; human, 2026-11-18). LAS Central is the system of record: the PDFs are in
 * SAP DMS (ZFS_LAS_WEB_T015), the stage in T001, the signing evidence, the replay ledger and the renewal
 * requests in workspace/portal-agreement-store.mjs. The portal keeps none of it and reads it from here:
 *
 *   listAgreements(customerId)                   the customer's agreements, newest first (v2 list item)
 *   issuedDocument / signedDocument              the PDFs, as stored, with their SHA-256
 *   ingestEvent(body)                            portal.agreement.signed.v1, ...renewal_requested.v1,
 *                                                ...renewal_withdrawn.v1 (replies as the contract's table)
 *
 * `customerId` is the portal's customer (vendor) id, a number; the customer is found by PORTAL-<id>
 * (portal-customer.mjs) and only their own agreements are visible: another's is agreement_not_found. A
 * refusal is an AgreementError: { status, code, message, field? } (the controller shapes the JSON).
 * An "agreement id" is <companyCode>-<srNo>-<version> (sanctionAgreement.js), URL-safe.
 */
import { createHash } from "node:crypto";
import { localStamp } from "../services/index.mjs";
import { SANC_STAGE, agreementExpiry, agreementId, base64ToBytes, parseAgreementComments, parseAgreementId } from "../../src/utils/sanctionAgreement.js";
import { agreementReference } from "../../src/modals/details/agreementPdf.js";
import { agreementServices } from "./sap/customer.mjs";
import { agreementDaysOf, agreementFlowOn, readAgreement, recordSignature } from "./sap/sanction-agreement.mjs";
import { sanctionDocuments } from "./sap/sanction-documents.mjs";
import { readCustomerLoans, readProposalByKey } from "./customer-journey.mjs";
import { initiateAfterSignature } from "../controllers/pledging.controller.mjs";
import { readStore, updateStore } from "../workspace/portal-agreement-store.mjs";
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
const invalid = (message, field) => new AgreementError(422, "invalid_event", message, field);

export const CONTRACT_VERSION = "1.0";
const SIGNED_MAX = 5 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
/* JSON with its keys sorted at every level: the same event always digests the same. */
const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const digestOf = (body) => sha(stable(body));

/* One signing at a time: the SAP write and the ledger entry that follows it are one step to the portal. */
let chain = Promise.resolve();
const serial = (run) => {
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
};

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
  const store = readStore();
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

/* ---- inbound events -------------------------------------------------------------------------------- */

/* The evidence keys LAS keeps (the contract's allow-list), each cut to 300 characters. */
export const EVIDENCE_KEYS = [
  "issued_sha256", "signed_sha256", "signer_name", "signer_designation", "signer_mobile_masked", "otp_channel", "otp_verified_at",
  "otp_proof_id", "signature_method", "details_confirmed_at", "signed_at", "ip", "user_agent", "signature_block_applied",
];

function envelope(body, type) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("The event must be a JSON object.");
  if (body.contract_version !== CONTRACT_VERSION) throw invalid(`contract_version must be ${CONTRACT_VERSION}.`, "contract_version");
  if (body.event_type !== type) throw invalid("event_type does not match.", "event_type");
  if (!UUID.test(text(body.event_id))) throw invalid("event_id must be a UUID.", "event_id");
  if (text(body.source_system) !== "LAS-Customer-Portal") throw invalid("source_system must be LAS-Customer-Portal.", "source_system");
  if (!Number.isFinite(Date.parse(text(body.occurred_at)))) throw invalid("occurred_at must be an ISO timestamp.", "occurred_at");
  customerIdOf(body.customer_id);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(text(body.agreement_id))) throw invalid("agreement_id is not valid.", "agreement_id");
  return { eventId: text(body.event_id).toLowerCase(), customerId: customerIdOf(body.customer_id), agreementId: text(body.agreement_id) };
}

/* The ledger entry of an event seen before: "same" (answer as a duplicate), or a conflict. */
function replayOf(store, eventId, digest) {
  const seen = store.events[eventId];
  if (!seen) return null;
  if (seen.digest === digest) return "same";
  throw new AgreementError(409, "event_conflict", "This event_id was used for a different event.", "event_id");
}

function validBase64(b64) {
  const s = text(b64);
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    return Buffer.from(base64ToBytes(s));
  } catch {
    return null;
  }
}

async function signedEvent(body, { pledge, today }) {
  const { eventId, customerId, agreementId: id } = envelope(body, "portal.agreement.signed.v1");
  const digest = digestOf(body);
  const store0 = readStore();
  if (replayOf(store0, eventId, digest) === "same") return { status: 200, body: { accepted: true, duplicate: true } };

  const ev = body.signing?.evidence;
  if (!body.signing || body.signing.method !== "esign") throw invalid("signing.method must be esign.", "signing.method");
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) throw invalid("signing.evidence is required.", "signing.evidence");
  const doc = body.document;
  if (!doc || typeof doc !== "object") throw invalid("document is required.", "document");
  if (text(doc.mime_type) !== "application/pdf") throw invalid("document.mime_type must be application/pdf.", "document.mime_type");
  const bytes = validBase64(doc.base64);
  if (!bytes) throw invalid("document.base64 is not valid base64.", "document.base64");
  if (!bytes.length || bytes.length > SIGNED_MAX) throw invalid("The signed PDF must be between 1 byte and 5 MB.", "document.base64");
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw invalid("The signed document is not a PDF.", "document.base64");
  const signedSha = sha(bytes);
  if (text(doc.sha256).toLowerCase() !== signedSha) throw invalid("document.sha256 does not match the document.", "document.sha256");
  if (text(ev.signed_sha256).toLowerCase() !== signedSha) throw invalid("evidence.signed_sha256 does not match the document.", "signing.evidence.signed_sha256");
  if (!Number.isFinite(Date.parse(text(body.signed_at)))) throw invalid("signed_at must be an ISO timestamp.", "signed_at");
  const proofId = text(ev.otp_proof_id);
  if (!proofId || proofId.length > 100) throw invalid("evidence.otp_proof_id is required.", "signing.evidence.otp_proof_id");

  return serial(async () => {
    const ctx = await ownAgreement(customerId, id);
    const store = readStore();
    // Written twice (a lost reply): the second is the first, whichever of the two arrived.
    if (ctx.signedDoc) {
      if (ctx.signedDoc.sha256 !== signedSha) throw new AgreementError(409, "agreement_already_signed", "This agreement is already signed.");
      await keep(store, ctx, { eventId, digest, proofId, body, ev, signedSha, type: "portal.agreement.signed.v1" });
      return { status: 200, body: { accepted: true, duplicate: true } };
    }
    if (statusOf(ctx, today, agreementDaysOf(ctx.services.documents)) !== "sent")
      throw new AgreementError(409, "agreement_superseded", "This agreement is no longer open for signature.");
    if (text(ev.issued_sha256).toLowerCase() !== ctx.offer.sha256)
      throw new AgreementError(409, "agreement_reissued", "The agreement was re-issued: the document signed is not the current one.");
    if (store.otpProofs[proofId]) throw new AgreementError(409, "otp_proof_used", "This verification code was already used.");
    let signed;
    try {
      signed = await recordSignature(ctx.p, { bytes: new Uint8Array(bytes), by: "PORTAL", originalSha256: ctx.offer.sha256, signedSha256: signedSha }, ctx.services, { today });
    } catch (e) {
      if (e.status === 409) throw new AgreementError(409, /expired/.test(e.message) ? "agreement_superseded" : "agreement_already_signed", e.message);
      if (e.status === 422) throw invalid(e.message);
      throw e;
    }
    await keep(store, ctx, { eventId, digest, proofId, body, ev, signedSha, type: "portal.agreement.signed.v1" });
    // Pledging at once (human, 2026-11-17). Not taken now: the signature stands and LAS's job initiates it again.
    const pledging = await pledge({ ...ctx.p, sancStage: SANC_STAGE.signed });
    if (!pledging.initiated && !pledging.held) console.error(`SANCTION_AGREEMENT_PLEDGING_PENDING ${id}: ${pledging.error}`);
    console.log(`PORTAL_AGREEMENT_SIGNED ${id} duplicate=${!!signed.duplicate} pledging=${pledging.initiated || pledging.held ? "initiated" : "pending"}`);
    return { status: 200, body: { accepted: true, duplicate: !!signed.duplicate } };
  });
}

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

/* The ledger entry, the proof as used, and the evidence: one write. */
function keep(store, ctx, { eventId, digest, proofId, body, ev, signedSha, type }) {
  const evidence = {};
  for (const k of EVIDENCE_KEYS) if (ev[k] !== undefined && ev[k] !== null) evidence[k] = String(ev[k]).slice(0, 300);
  return updateStore((st) => {
    st.events[eventId] = { digest, type, agreementId: ctx.id, at: new Date().toISOString() };
    st.otpProofs[proofId] = ctx.id;
    st.agreements[ctx.id] = {
      customerId: text(body.customer_id),
      signedAt: text(body.signed_at),
      signedBy: text(body.signed_by).slice(0, 200),
      ip: text(body.client_ip).slice(0, 64),
      evidence,
      signedSha256: signedSha,
      receivedAt: new Date().toISOString(),
    };
  });
}

/* Renewal asks: a task for a person, never an automatic new version. One open request per agreement. */
async function renewalEvent(body, type, { today }) {
  const { eventId, customerId, agreementId: id } = envelope(body, type);
  const digest = digestOf(body);
  const requested = type === "portal.agreement.renewal_requested.v1";
  return serial(async () => {
    if (replayOf(readStore(), eventId, digest) === "same") return { status: 200, body: { accepted: true, duplicate: true } };
    const ctx = await ownAgreement(customerId, id);
    const at = requested ? text(body.requested_at) : text(body.withdrawn_at);
    if (!Number.isFinite(Date.parse(at))) throw invalid(`${requested ? "requested_at" : "withdrawn_at"} must be an ISO timestamp.`, requested ? "requested_at" : "withdrawn_at");
    const status = statusOf(ctx, today, agreementDaysOf(ctx.services.documents));
    let outcome = { accepted: true };
    await updateStore((st) => {
      const open = st.renewals[ctx.id]?.state === "requested";
      if (requested) {
        if (status === "superseded") outcome = { accepted: true, ignored: "superseded" };
        else if (open) outcome = { accepted: true, ignored: "already_requested" };
        else st.renewals[ctx.id] = { state: "requested", requestedAt: at, note: text(body.note).slice(0, 500), eventId };
      } else if (!open) outcome = { accepted: true, ignored: "not_requested" };
      else st.renewals[ctx.id] = { state: "none", requestedAt: st.renewals[ctx.id].requestedAt, withdrawnAt: at };
      st.events[eventId] = { digest, type, agreementId: ctx.id, at: new Date().toISOString() };
    });
    if (!outcome.ignored) console.log(`PORTAL_AGREEMENT_RENEWAL ${requested ? "REQUESTED" : "WITHDRAWN"} ${ctx.id} customer=${customerId}`);
    return { status: 200, body: outcome };
  });
}

/* One event from the portal: { status, body } as the contract's reply table, or an AgreementError. */
export async function ingestEvent(body, { pledge = initiateAfterSignature, today = localStamp().date } = {}) {
  const type = text(body?.event_type);
  if (type === "portal.agreement.signed.v1") return signedEvent(body, { pledge, today });
  if (type === "portal.agreement.renewal_requested.v1" || type === "portal.agreement.renewal_withdrawn.v1") return renewalEvent(body, type, { today });
  throw invalid("event_type is not one LAS takes.", "event_type");
}
