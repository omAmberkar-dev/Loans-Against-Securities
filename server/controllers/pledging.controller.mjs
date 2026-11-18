/*
 * Collateral pledging, between the Sanction Maker and the Sanction Checker (human, 2026-11-03).
 * TPI is the store: LAS keeps nothing of it, writes nothing of it to SAP, and approves nothing
 * of it (TPI pledges; services/pledging.mjs has the rules, integrations/tpi-pledging.mjs the HTTP).
 *
 *   GET  /api/pledging[?fresh=1]              TPI's list as read now: counts and when (the
 *                                             screen's Refresh; the records come with /api/state)
 *   GET  /api/pledging/preview?companyCode=&srNo=   the body that would be sent (read only)
 *   POST /api/pledging/initiate { companyCode, srNo }  Initiate Pledging (maker): for an
 *                                             application saved without it, a legacy one, or
 *                                             one whose first try failed
 *
 * Save and Initiate Pledging is the proposalCreate command with initiatePledging: true
 * (command.controller.mjs): pledgingPreflight checks the TPI body before SAP is written, the
 * SAP save runs as ever, then initiateAfterSave posts to TPI and says plainly if it did not.
 * The checker's Approve, Reject and Pushback re-read TPI first (checkPledgedForChecker).
 *
 * The body is buildTpiCollateralRequest's, with SanctionNo = the application's SAP SrNo (the
 * Request Id), decided 2026-11-03: SAP's Sanction No exists only after the checker's approval.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { postPledging, readPledging } from "../integrations/tpi-pledging.mjs";
import { DomainError, command, permissions } from "../services/index.mjs";
import {
  CHECKER_DECISIONS,
  awaitingChecker,
  buildPledgingRequest,
  checkNoDuplicate,
  checkerRefusal,
  initiateRefusal,
  pledgingBodyOptions,
} from "../services/pledging.mjs";
import { keyOfApplication, keyOfRecord, pledgingKey } from "../../src/utils/pledging.js";
import { alphaOut } from "../../src/utils/sapNumber.js";
import { checkedCollateral, readDemat, tpiCollateralFor } from "./tpi-collateral.controller.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { agreementFlowOn } from "../integrations/sap/sanction-agreement.mjs";

const shownNo = (v) => alphaOut(String(v ?? ""));
/* Initiations under way, by key: a second one at the same moment is refused, not raced. */
const inFlight = new Set();

/* TPI's list, or the reason it could not be read: { list } | { error }. */
export const readPledgingSafely = (options) =>
  readPledging(options).then(
    (list) => ({ list }),
    (e) => ({ error: e.message }),
  );

/* The workspace snapshot's `pledging`: TPI's records of LAS's applications only (TPI lists every
   record it holds), or the reason TPI could not be read. */
export function pledgingSnapshot(s, read) {
  if (read.error) return { source: "tpi", error: read.error, records: [] };
  const keys = new Set(s.proposals.map(keyOfApplication));
  const { records, ...rest } = read.list;
  return { source: "tpi", ...rest, records: records.filter((r) => keys.has(keyOfRecord(r))) };
}

/*
 * Sends one application's body to TPI: refused (409) when TPI already holds a record under its
 * key or another initiation of it is under way; then read again to confirm it. Resolves with
 * { initiated: true, status, answer, confirmed, records, confirmError? }.
 */
export async function initiatePledging({ companyCode, srNo, body }, { read = readPledging, post = postPledging } = {}) {
  const key = pledgingKey(companyCode, srNo);
  if (inFlight.has(key)) throw new DomainError(`Collateral pledging is already being initiated for Request Id ${shownNo(srNo)}. Wait for it to finish.`, 409);
  inFlight.add(key);
  try {
    checkNoDuplicate(await read({ fresh: true }), { companyCode, srNo });
    const sent = await post(body);
    const after = await read({ fresh: true }).catch((e) => ({ error: e.message }));
    const records = (after.records || []).filter((r) => keyOfRecord(r) === key);
    return { initiated: true, status: sent.status, answer: sent.answer, confirmed: records.length > 0, records, ...(after.error && { confirmError: after.error }) };
  } finally {
    inFlight.delete(key);
  }
}

/* What the screen says of an initiation: { message, warning? }. */
export function initiationOutcome(srNo, r) {
  const message = `Collateral pledging initiated in TPI for Request Id ${shownNo(srNo)} (Initiated). The application reaches the Sanction Checker once TPI marks every collateral line Pledged.`;
  if (r.confirmed) return { message };
  return {
    message,
    warning: `TPI accepted the pledging request (HTTP ${r.status}), but ${r.confirmError ? `its list could not be read again: ${r.confirmError}` : "its list does not show the record yet"}. Refresh Collateral Pledging to see it; LAS reads TPI before sending, so it is never sent twice.`,
  };
}

/*
 * Save and Initiate Pledging, before anything is saved: the application as the save would make
 * it (on a throwaway copy), its customer's demat, every rule of the TPI body, and TPI reachable.
 * A refusal refuses the save. Resolves with what initiateAfterSave needs: { p, account }.
 * prepareCommand (sap/customer.mjs) calls it with the save's `pre`.
 */
export function pledgingPreflight(s, u, b, { demat = readDemat, read = readPledging } = {}) {
  return async (pre) => {
    const draft = structuredClone(s);
    const { id } = command(draft, u, "proposalCreate", b, pre);
    const p = draft.proposals.find((x) => x.id === id);
    try {
      const account = await demat(p.partner);
      // SanctionNo and each line's LineNo follow once SAP numbers the application and its lines.
      checkedCollateral(p, account, { numbered: false });
      await read();
      return { p, account };
    } catch (e) {
      e.message = `${e.message} Nothing was saved.`;
      throw e;
    }
  };
}

/* After the SAP save: posts the application SAP numbered, each line with the LineNum SAP gave it
   (createLasSanction's lineNos, in the lines' order). Never throws: { initiated: false, error }
   when TPI did not take it, so the save is still reported, with that. */
export async function initiateAfterSave(lasSanction, checked, deps) {
  // Each line with the LineNum SAP just gave it: TPI's LineNo (human, 2026-11-16).
  const lineNos = lasSanction.lineNos || [];
  const p = {
    ...checked.p,
    companyCode: lasSanction.companyCode,
    sapSrNo: lasSanction.srNo,
    collateralLines: (checked.p.collateralLines || []).map((l, i) => ({ ...l, lineNo: lineNos[i] || l.lineNo || "" })),
  };
  try {
    const { body } = buildPledgingRequest(p, { dematOf: () => checked.account?.dematId || "" });
    return await initiatePledging({ companyCode: p.companyCode, srNo: p.sapSrNo, body }, deps);
  } catch (e) {
    return { initiated: false, error: e.message, status: e.status || 502 };
  }
}

/*
 * The agreement flow (human, 2026-11-17): the customer's signed agreement recorded (SancStage 20),
 * pledging is initiated at once with the body built from SAP again. Never throws: { initiated: false,
 * error } when TPI did not take it (or already holds it: then `held`), so the signature still stands;
 * LAS's job initiates it again (sanction-pipeline.mjs).
 */
export async function initiateAfterSignature(p, deps) {
  try {
    const built = await tpiCollateralFor({ companyCode: p.companyCode, srNo: p.sapSrNo }, {}, pledgingBodyOptions);
    return await initiatePledging({ companyCode: p.companyCode, srNo: p.sapSrNo, body: built.body }, deps);
  } catch (e) {
    return { initiated: false, error: e.message, status: e.status || 502, ...(e.status === 409 && { held: true }) };
  }
}

/* The checker's Approve, Reject or Pushback of a pending application: TPI read again, and
   refused unless it is Pledged (409), or when TPI cannot be read (503). */
export async function checkPledgedForChecker(s, action, payload, { read = readPledging } = {}) {
  if (!CHECKER_DECISIONS.has(action)) return;
  const p = s.proposals.find((x) => x.id === payload?.id);
  // Not pending: the command's own rules refuse it, with their own words.
  if (!awaitingChecker(p)) return;
  let list;
  try {
    list = await read({ fresh: true });
  } catch (e) {
    throw new DomainError(`TPI's collateral pledging could not be read, so the decision was not made (nothing was changed): ${e.message}`, 503);
  }
  const refused = checkerRefusal(p, list);
  if (refused) throw new DomainError(refused, 409);
}

/* GET /api/pledging — TPI's list as read now (fresh=1 skips the few seconds' cache). */
export async function getPledging({ res, url }) {
  const { records, ...rest } = await readPledging({ fresh: url.searchParams.get("fresh") === "1" });
  return sendJson(res, 200, { source: "tpi", ...rest });
}

/* GET /api/pledging/preview — the body Initiate Pledging would send, unsent. */
export async function getPledgingPreview({ res, url }) {
  const q = url.searchParams;
  const { application, ...out } = await tpiCollateralFor({ companyCode: q.get("companyCode"), srNo: q.get("srNo") }, {}, pledgingBodyOptions);
  return sendJson(res, 200, out);
}

/* POST /api/pledging/initiate — Initiate Pledging on a saved application, built again from SAP. */
export async function postPledgingInitiate({ req, res, user }) {
  if (!permissions.pledgingInitiate.includes(user?.role))
    throw new DomainError(`You are signed in as ${user?.role}, and only a maker initiates collateral pledging.`, 403);
  const { companyCode, srNo } = await readJsonBody(req);
  const built = await tpiCollateralFor({ companyCode, srNo }, {}, pledgingBodyOptions);
  const p = built.application;
  const refused = initiateRefusal(p, { agreementFlow: agreementFlowOn(sapService("lasSanction")) });
  if (refused) throw new DomainError(refused, 409);
  const r = await initiatePledging({ companyCode: p.companyCode, srNo: p.sapSrNo, body: built.body });
  return sendJson(res, 200, { ok: true, ...r, body: built.body, ...initiationOutcome(p.sapSrNo, r) });
}
