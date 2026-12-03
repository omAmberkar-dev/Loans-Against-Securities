/*
 * What LAS kept in data/portal-agreements.json about agreements, now read from SAP (AGENTS.md; Rakshit's migration plan, #las 2026-12-02:
 * portal-agreements.json → T047 signing evidence, T048 renewals). Service "lasAgr" (ZFS_SD_LASAGR), as read from the live $metadata 2026-12-03:
 *
 *   LasAgreementSigning (T047, key agreement_id)  signed_at, received_at, signed_by_user, client_ip, issued_sha256, signed_sha256, signer_*,
 *                                                 otp_*, signature_method, details_confirmed_at, signed_doc_number ...
 *                                                 The portal writes the row; SAP validates the OTP proof on create (validateOtpProof), so LAS
 *                                                 no longer keeps its own used-proof ledger.
 *   LasAgreementRenewal (T048, key agreement_id)  state, requested_at, note, event_id, withdrawn_at
 *
 *   readAgreementRecords(agr)   { agreements: { id: { signedAt } }, renewals: { id: { state, requestedAt, note, withdrawnAt } } }, as the file
 *                               store's two maps gave them; a renewal is "requested" only while T048 says so and it was not withdrawn
 *   readRenewal(agr, id)        one agreement's renewal, or null
 *
 * LAS only reads here: the portal writes both tables. The inbound replay ledger is gone with the portal's HTTP events (the T030 event stream
 * has its own idempotency by source_key), and so is the "agreement sent" queue (sap/agreement-sent-event.mjs).
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const SIGNING_SET = "LasAgreementSigning";
export const RENEWAL_SET = "LasAgreementRenewal";

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");

/* A T048 row → the renewal as LAS's screens take it. */
export function renewalOf(row) {
  if (!row) return null;
  const withdrawnAt = text(row.withdrawn_at);
  return {
    state: text(row.state) === "requested" && !withdrawnAt ? "requested" : "none",
    requestedAt: text(row.requested_at),
    note: text(row.note),
    ...(withdrawnAt && { withdrawnAt }),
  };
}

export async function readAgreementRecords(agr, deps = {}) {
  const all = deps.readAll || readAll;
  const [signings, renewals] = await Promise.all([all(agr, SIGNING_SET, "", "agreement signings"), all(agr, RENEWAL_SET, "", "agreement renewals")]);
  return {
    agreements: Object.fromEntries(signings.map((r) => [text(r.agreement_id), { signedAt: text(r.signed_at) }])),
    renewals: Object.fromEntries(renewals.map((r) => [text(r.agreement_id), renewalOf(r)])),
  };
}

export async function readRenewal(agr, agreementId, deps = {}) {
  const res = await (deps.request || sapRequest)(agr, "GET", `${RENEWAL_SET}(agreement_id='${quote(agreementId)}')`);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300)
    throw new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} the renewal of agreement ${agreementId}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return renewalOf(res.body);
}
