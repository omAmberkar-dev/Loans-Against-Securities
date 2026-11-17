/*
 * Collateral added to an approved sanction (human, 2026-11-04: "when we are pledging more
 * securities we have to reflect that in all our SAP tables; the SAP approval process has to be
 * gone through"). SAP holds every step; LAS keeps nothing of its own:
 *
 *   collateralAddition (maker) { id, collateralLines }
 *     1. the rules (applications.mjs), the lines checked against the collateral master as on
 *        create, on a throwaway copy
 *     2. the TPI body of the new lines only, under the sanction's Request Id as its own pledging
 *        (services/pledging.mjs), with the customer's demat; TPI read, and refused (409) when it
 *        already holds any of these securities under that Request Id
 *     3. each line POSTed to ZFS_LAS_WEB_T003 with no purchase deal: on an approved sanction that
 *        is what marks it awaiting the checker (sap-workspace.mjs)
 *     4. the body POSTed to TPI. TPI refusing removes the lines from T003 again: nothing is left
 *        half done
 *
 *   collateralAdditionDecide (checker) { id, decision: "Approve" | "Reject", remarks }
 *     Approve  only once TPI shows every added line Pledged (02); then, per line, its purchase
 *              SecurityDeal (security-deal.mjs) recorded on the line (PurTransaction), a line
 *              that already names one never getting a second; then the sanction's header
 *              (T001) with the collateral value, LTV and max loan of all its lines
 *     Reject   the pending lines removed from T003. TPI has no delete: its record of them stays
 *              (docs/COLLATERAL-PLEDGING.md, open points)
 *
 * The facility (Sanction No, its limit) is not changed: added collateral covers the same limit.
 */
import { DomainError, command } from "../services/index.mjs";
import { buildPledgingRequest } from "../services/pledging.mjs";
import { keyOfRecord, pledgingKey } from "../../src/utils/pledging.js";
import { alphaOut } from "../../src/utils/sapNumber.js";
import { odataErrorMessage, sapRequest } from "../integrations/sap/client.mjs";
import { sapLasSanctionService, sapService } from "../integrations/sap/customer.mjs";
import { lasSancService } from "../integrations/sap/lookups.mjs";
import {
  buildCollateralLinePayload,
  collateralLinePath,
  lineKey,
  lasSanctionPath,
  readCollateralLines,
  recordSecurityDeal,
  updateLasSanction,
} from "../integrations/sap/loan-sanction.mjs";
import { readCollateralMaster } from "../integrations/sap/security-class.mjs";
import { createSecurityDeal } from "../integrations/sap/security-deal.mjs";
import { postPledging, readPledging } from "../integrations/tpi-pledging.mjs";
import { readDemat } from "./tpi-collateral.controller.mjs";

export const ADDITION_ACTIONS = new Set(["collateralAddition", "collateralAdditionDecide"]);

const text = (v) => String(v ?? "").trim();
const today = () => new Date().toISOString().slice(0, 10);
/* An approval or addition under way, by application: never two at once. */
const inFlight = new Set();

/* TPI's lines of these securities under the sanction's Request Id, newest first. A security
   pledged on the sanction already may be pledged again (human, 2026-11-12): an added line is
   matched to the NEWEST TPI line of its security (the pledge just sent), whether TPI keeps it in
   a record of its own or beside the sanction's first pledge, never to an older one. */
function tpiLinesOf(list, p, securities) {
  const key = pledgingKey(p.companyCode, p.sapSrNo);
  const wanted = new Set(securities.map((x) => alphaOut(text(x))));
  return (list?.records || [])
    .filter((r) => keyOfRecord(r) === key)
    .flatMap((r) => r.lines || [])
    .filter((l) => wanted.has(alphaOut(text(l.security))))
    .sort((a, b) => text(b.createdAt).localeCompare(text(a.createdAt)));
}

/* Why the checker may not approve the addition yet ("" when every added line is Pledged). */
export function additionPledgeRefusal(list, p) {
  const pending = p.pendingCollateralLines || [];
  const lines = tpiLinesOf(list, p, pending.map((l) => l.securityClass));
  /* Each added line by TPI's line of the same LineNo (T003's line number, TPI's key since
     2026-11-16); a line without one (sent before TPI took LineNo) by the newest of its security. */
  const sameNo = (a, b) => text(a) && text(b) && alphaOut(text(a)) === alphaOut(text(b));
  const newest = (l) =>
    text(l.lineNo)
      ? lines.find((t) => sameNo(t.lineNo, l.lineNo)) || lines.find((t) => !text(t.lineNo) && alphaOut(text(t.security)) === alphaOut(text(l.securityClass)))
      : lines.find((t) => alphaOut(text(t.security)) === alphaOut(text(l.securityClass)));
  const missing = pending.filter((l) => !newest(l));
  if (missing.length)
    return `TPI holds no pledging for ${missing.map((l) => l.securityClass).join(", ")} under Request Id ${alphaOut(text(p.sapSrNo))}, so the added collateral cannot be approved.`;
  const open = pending.filter((l) => text(newest(l)?.status) !== "02");
  if (open.length)
    return `TPI has not pledged ${open.map((l) => l.securityClass).join(", ")} yet (Initiated). The checker approves added collateral once TPI marks it Pledged.`;
  return "";
}

/* Removes the lines from T003 (each by its LineNo, else Security); one SAP no longer has counts
   as removed. Returns what it could not remove. */
async function removeLines(service, p, lines) {
  const left = [];
  for (const line of lines) {
    const security = text(line.securityClass);
    const path = collateralLinePath(p.companyCode, p.sapSrNo, line);
    try {
      const read = await sapRequest(service, "GET", path);
      if (read.status === 404) continue;
      const etag = read.body?.["@odata.etag"];
      const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": etag || "*" });
      if (res.status !== 204 && res.status !== 200 && res.status !== 404) left.push(`${security} (${odataErrorMessage(res.body, `HTTP ${res.status}.`)})`);
    } catch (e) {
      left.push(`${security} (${e.message})`);
    }
  }
  return left;
}

/* The maker's addition: steps 1 to 4 above. Resolves with the command's `pre`. */
async function addCollateral(s, u, b, deps) {
  const service = deps.lasSanction();
  const collateralMaster =
    s.sapRows?.securities ?? (await readCollateralMaster(s, deps.secClass(), deps.lasSanc(), s.sapRows?.partners));
  const pre = { collateralMaster };
  // 1. The rules, on a copy: what the addition would make.
  const draft = structuredClone(s);
  command(draft, u, "collateralAddition", b, pre);
  const p = draft.proposals.find((x) => x.id === b.id);
  const lines = p.pendingCollateralLines;
  // 2. The TPI body of the new lines, and TPI holding none of them yet.
  const account = await deps.demat(p.partner);
  const dematOf = () => account?.dematId || "";
  // Checked now, before SAP is touched; sent in step 4 with SAP's line numbers (LineNo).
  buildPledgingRequest({ ...p, collateralLines: lines }, { dematOf });
  let list;
  try {
    list = await deps.read({ fresh: true });
  } catch (e) {
    throw new DomainError(`TPI's collateral pledging could not be read, so nothing was saved: ${e.message}`, 503);
  }
  // A pledge of these securities TPI has not finished yet (its newest line Initiated): refused.
  const tpi = tpiLinesOf(list, p, lines.map((l) => l.securityClass));
  const held = lines
    .map((l) => tpi.find((t) => alphaOut(text(t.security)) === alphaOut(text(l.securityClass))))
    .filter((t) => t && text(t.status) === "01");
  if (held.length)
    throw new DomainError(
      `TPI is still pledging ${[...new Set(held.map((l) => l.security))].join(", ")} under Request Id ${alphaOut(text(p.sapSrNo))} (Initiated). Wait for it before adding the same security again. Nothing was saved.`,
      409,
    );
  // 3. The lines in T003, with no purchase deal yet.
  const base = lasSanctionPath(p.companyCode, p.sapSrNo);
  const saved = [];
  for (const l of lines) {
    const res = await sapRequest(service, "POST", base + "/_Collateral", "", buildCollateralLinePayload(l));
    if (res.status !== 201 && res.status !== 200) {
      const left = await removeLines(service, p, saved);
      throw new DomainError(
        `SAP did not add collateral line ${l.securityClass}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}${
          left.length ? ` These lines it added could not be removed again: ${left.join("; ")}.` : " Nothing was kept."
        }`,
        res.status === 502 ? 503 : 502,
      );
    }
    // SAP's line number (LineNum, T003 key since 2026-11-12), to remove exactly it if TPI refuses.
    saved.push({ securityClass: l.securityClass, lineNo: text(res.body?.LineNum ?? res.body?.LineNo) });
  }
  // TPI requires each line's LineNo (SAP's LineNum): one SAP did not answer with is never sent blank.
  const unnumbered = saved.filter((x) => !x.lineNo).map((x) => x.securityClass);
  if (unnumbered.length) {
    const left = await removeLines(service, p, saved);
    throw new DomainError(
      `SAP saved the added collateral without a line number for ${unnumbered.join(", ")}, and TPI requires one, so it was not sent for pledging.${
        left.length ? ` SAP still holds these added lines; remove them in SAP: ${left.join("; ")}.` : " The lines were removed from SAP again; nothing was kept."
      }`,
      502,
    );
  }
  body.Collateral.forEach((c, i) => (c.LineNo = saved[i].lineNo));
  // 4. TPI, each line with the LineNo SAP gave it in T003 (TPI's key of the line, human
  //    2026-11-16). Refused: the lines go again.
  const numbered = lines.map((l, i) => ({ ...l, lineNo: saved[i].lineNo }));
  const { body } = buildPledgingRequest({ ...p, collateralLines: numbered }, { dematOf });
  try {
    const sent = await deps.post(body);
    return { ...pre, collateralAddition: { lines: saved.map((x) => x.securityClass), tpiStatus: sent.status } };
  } catch (e) {
    /* No answer: TPI may have made the record. The lines stay, awaiting the checker, who sees
       TPI's state and rejects them (removing them) if TPI holds nothing. */
    if (e.unanswered)
      throw new DomainError(
        `The added collateral is saved in SAP, but TPI did not answer the pledging request: ${e.message} Check Collateral Pledging; if TPI holds no record of it, the checker rejects the addition and it is added again.`,
        502,
      );
    const left = await removeLines(service, p, saved);
    throw new DomainError(
      `TPI did not take the pledging of the added collateral: ${e.message}${
        left.length ? ` SAP still holds these added lines; remove them in SAP: ${left.join("; ")}.` : " The lines were removed from SAP again; nothing was kept."
      }`,
      e.status || 502,
    );
  }
}

/* The checker's decision. Resolves with the command's `pre`. */
async function decideAddition(s, u, b, deps) {
  // The rules first, on a copy (Approve without deals yet: only the rules are wanted).
  command(structuredClone(s), u, "collateralAdditionDecide", b, { securityDeals: [] });
  const p = s.proposals.find((x) => x.id === b.id);
  const service = deps.lasSanction();
  const pending = p.pendingCollateralLines || [];
  if (b.decision === "Reject") {
    const left = await removeLines(service, p, pending);
    if (left.length) throw new DomainError(`SAP did not remove the added collateral: ${left.join("; ")}. Reject it again.`, 502);
    return { removed: pending.map((l) => l.securityClass) };
  }
  let list;
  try {
    list = await deps.read({ fresh: true });
  } catch (e) {
    throw new DomainError(`TPI's collateral pledging could not be read, so the decision was not made (nothing was changed): ${e.message}`, 503);
  }
  const refused = additionPledgeRefusal(list, p);
  if (refused) throw new DomainError(refused, 409);
  // Per line its purchase deal, recorded on it; a line that already names one keeps it.
  const onSap = await readCollateralLines(p, service);
  const securityDeals = [];
  const failed = [];
  for (const l of pending) {
    const named = text(onSap.get(lineKey(l))?.PurTransaction);
    if (named) {
      securityDeals.push({ securityClass: l.securityClass, number: named });
      continue;
    }
    let deal;
    try {
      deal = await createSecurityDeal(p, l, deps.securityDeal(), today());
    } catch (e) {
      failed.push(`${l.securityClass}: the purchase deal was not created. ${text(e.message)}`);
      continue;
    }
    try {
      await recordSecurityDeal(p, l, deal, service);
      securityDeals.push({ securityClass: l.securityClass, number: deal.number });
    } catch (e) {
      failed.push(`${l.securityClass}: deal ${deal.number} was created, but saving it on the line failed: ${text(e.message)} Approve again to save it.`);
    }
  }
  if (failed.length)
    throw new DomainError(
      `The added collateral is not approved yet: ${failed.join(" ")}${securityDeals.length ? ` Done: ${securityDeals.map((d) => `${d.securityClass} deal ${d.number}`).join(", ")}.` : ""}`,
      502,
    );
  // The header's totals over every line, the added ones now included.
  const after = structuredClone(s);
  command(after, u, "collateralAdditionDecide", b, { securityDeals });
  try {
    await updateLasSanction(after.proposals.find((x) => x.id === b.id), service);
  } catch (e) {
    throw new DomainError(
      `The added collateral's purchase deals are made and recorded (${securityDeals.map((d) => d.number).join(", ")}), but SAP did not update the sanction's collateral totals: ${e.message} Approve again to update them.`,
      e.status || 502,
    );
  }
  return { securityDeals };
}

/*
 * The SAP and TPI half of the two actions, before the command runs on the workspace (the
 * command controller). `deps` stand in for SAP and TPI in tests.
 */
export async function prepareCollateralAddition(s, u, action, b, deps = {}) {
  const d = {
    lasSanction: () => sapLasSanctionService(),
    secClass: () => sapService("trmSecClass"),
    lasSanc: () => lasSancService(),
    securityDeal: () => sapService("trmSecDeal"),
    demat: readDemat,
    read: readPledging,
    post: postPledging,
    ...deps,
  };
  if (inFlight.has(b.id)) throw new DomainError("This sanction's added collateral is already being saved or decided. Wait for it to finish.", 409);
  inFlight.add(b.id);
  try {
    return action === "collateralAddition" ? await addCollateral(s, u, b, d) : await decideAddition(s, u, b, d);
  } finally {
    inFlight.delete(b.id);
  }
}
