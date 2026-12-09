/*
 * Loan Closure against SAP (rules: services/closure.mjs; spec: docs/LOAN-CLOSURE.md), through the
 * OData V4 service ZFS_SD_LASCLOSURE (service "lasClosure" in config/sap-services.json), the closure
 * table ZFS_LAS_WEB_T019 (LasClosure) with its security lines (T020, _Lines). The contract is the one
 * proposed to the SAP team (2026-11-17) and is not published yet: until the service is in
 * config/sap-services.json every closure action is refused in words, and the screens show no closure.
 *
 *   service    ZFS_SD_LASCLOSURE (OData V4, RAP; ZFS_R_/ZFS_C_LASCLOSURETP over table ZFS_LAS_WEB_T021, its lines
 *              T022), entity sets LasClosure and LasClosureLine, SAP's Z-names as the other LAS services have them
 *   key        Zbukrs (4), ZclosureNo (CHAR 10, numbered by SAP on create: highest + 1 per company code)
 *   header     Zsrno (the sanction's Request Id), ZsanctionNo, Zcustomer, Zstatus (01..05), ZinitRemarks,
 *              ZapprRemarks, Z<Step>Status / Z<Step>Note / Z<Step>At for Pledge, Sale, Letter, Cibil,
 *              ZinitBy/On, ZapprBy/On, ZmailedOn, ZdmsRef (letter), ZdmsCert, ZclosedOn, ChangedBy/Date/Time
 *   _Lines     ZlineNo, Zsecurity, Zisin, Zquantity, ZpurPrice, Zcurrency, ZtpiStatus, ZsaleTransaction,
 *              ZsaleStatus, ZerrorMsg
 *
 * The maker's Initiate POSTs the row with its lines in one deep insert (all or nothing); the
 * checker's decision PATCHes Status (with the remark, and who and when for an approval) with the
 * row's ETag; the processor (closure-processor.mjs) PATCHes the steps (updateClosure, updateClosureLine). Never retried blindly: SAP
 * numbers the row, so a request that got no answer is read back before another is sent.
 */
import { DomainError } from "../../services/index.mjs";
import {
  CLOSURE_CODE,
  DECISION_CODE,
  checkClear,
  checkDecision,
  checkInitiate,
  checkResubmit,
  closureFromSap,
} from "../../services/closure.mjs";
import { closureCheck } from "../../services/closure-check.mjs";
import { closureCandidates, readyRows } from "../../services/closure-ready.mjs";
import { today } from "../../services/validation.mjs";
import { ALLOCATION_SET, readFlowTypes } from "./allocation.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { RECIEPT_FLOWS } from "./invoice-report.mjs"; // used only inside functions: invoice-report reaches this module through an import cycle
import { readAll } from "./security-class.mjs";

export const CLOSURE_SET = "LasClosure";
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const utcStamp = (at = new Date()) => ({
  date: at.toISOString().slice(0, 10),
  time: at.toISOString().slice(11, 19),
});
const sapUser = (username) => text(username).slice(0, 12);

export const closurePath = (k) =>
  `${CLOSURE_SET}(Zbukrs='${quote(k.Zbukrs)}',ZclosureNo='${quote(k.ZclosureNo)}')`;

/* Every closure SAP holds, with its lines, as the screens read them. */
export async function readClosures(service, stamp) {
  const rows = await readAll(
    service,
    CLOSURE_SET,
    `$expand=${encodeURIComponent("_Lines")}`,
    "closure list",
  );
  return rows.map((r) => closureFromSap(r, stamp));
}

/*
 * What the facility owes and what the customer holds, from SAP now: its company code's dues (T008),
 * the flow types (a disbursement is never a due) and the workspace's loans and receipts
 * (services/closure-check.mjs). Without the flow types a disbursement could be counted as a due, so
 * a failed read fails the check.
 */
export async function readFacilityCheck(s, p, { allocation, master }) {
  const [dues, types] = await Promise.all([
    readCompanyDues(allocation, p.companyCode),
    readFlowTypes(master),
  ]);
  return facilityCheck(s, p, dues, types, today());
}

/* A company code's dues (T008) as the screens read them. Imported when called: sap-workspace.mjs
   imports this module (readClosures), so not at the top. */
async function readCompanyDues(allocation, companyCode) {
  const { allocationFromSap } = await import(
    "../../workspace/sap-workspace.mjs"
  );
  const rows = await readAll(
    allocation,
    ALLOCATION_SET,
    `$filter=${encodeURIComponent(`Zbukrs eq '${quote(companyCode)}'`)}`,
    "dues",
  );
  return rows.map(allocationFromSap);
}

/* The dues check of one facility from dues and flow types already read, as of `asOf`. */
function facilityCheck(s, p, dues, types, asOf) {
  const loans = s.loans.filter((l) => l.proposalId === p.id);
  return closureCheck({
    proposal: p,
    dues,
    receipts: s.receipts,
    deals: loans.map((l) => l.sapTransaction),
    loans,
    categoryOf: (flowType) => types.get(flowType)?.category || "",
    receiptFlows: RECIEPT_FLOWS,
    today: asOf,
  });
}

/*
 * The facilities ready for closure on `keyDate` (services/closure-ready.mjs): matured before it, and with
 * nothing outstanding in SAP. One read of the dues per company code among the matured facilities (and the
 * flow types once), not one per facility; nothing is read when none has matured. A failed read fails the
 * list: a facility whose dues are unknown is never listed as clear.
 */
export async function readClosureReady(s, { allocation, master, keyDate }) {
  const candidates = closureCandidates({
    proposals: s.proposals,
    loans: s.loans,
    closures: s.closures,
    keyDate,
  });
  if (!candidates.length) return { keyDate, rows: [] };
  const codes = [...new Set(candidates.map(({ p }) => p.companyCode))];
  const [types, ...perCode] = await Promise.all([
    readFlowTypes(master),
    ...codes.map((c) => readCompanyDues(allocation, c)),
  ]);
  const duesOf = new Map(codes.map((c, i) => [c, perCode[i]]));
  return {
    keyDate,
    rows: readyRows(
      candidates,
      (p) => facilityCheck(s, p, duesOf.get(p.companyCode), types, keyDate),
      keyDate,
    ),
  };
}

/* The maker's Initiate: refused with the reason, or the facility's closure row made in SAP as pending
   (its lines with it). Returns { companyCode, closureNo }. */
export async function initiateClosure(s, u, b, { service, check }) {
  const p = s.proposals.find((x) => x.id === b.id);
  checkInitiate(p, s.closures, check);
  const held = (p.collateralLines || []).filter((l) => l.transaction);
  const stamp = utcStamp();
  const body = {
    Zbukrs: p.companyCode,
    Zsrno: text(p.sapSrNo),
    ZsanctionNo: text(p.sanctionNo),
    Zcustomer: text(p.partner),
    Zstatus: CLOSURE_CODE.pending,
    ZinitRemarks: text(b.reference).slice(0, 200),
    ZinitBy: sapUser(u.username),
    ZinitOn: today(),
    CreatedBy: sapUser(u.username),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
    _Lines: held.map((l, i) => ({
      ZlineNo: String(i + 1).padStart(8, "0"),
      ZcollLinenum: text(l.lineNo).padStart(8, "0").slice(-8),
      Zsecurity: text(l.securityClass),
      Zisin: text(l.isin),
      Zcurrency: p.currency || "INR",
      Zquantity: l.quantity,
      ...(l.unitValue != null && { ZpurPrice: l.unitValue }),
    })),
  };
  const res = await sapRequest(service, "POST", CLOSURE_SET, "", body);
  if (res.status === 502 || res.status === 504)
    throw new DomainError(
      `SAP did not answer, so the closure may or may not have been saved. ${odataErrorMessage(res.body)} Refresh the facility: a saved closure shows on it, and LAS will not start a second one.`,
      503,
    );
  const closureNo = text(res.body?.ZclosureNo);
  if ((res.status !== 201 && res.status !== 200) || !closureNo)
    throw new DomainError(
      `Closure was not started - SAP refused it: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      502,
    );
  return {
    companyCode: p.companyCode,
    closureNo: unpadded(closureNo),
    sapClosureNo: closureNo,
  };
}

/* The row as SAP holds it now, with its ETag. */
async function readRow(service, closure) {
  const key = {
    Zbukrs: closure.companyCode,
    ZclosureNo: closure.sapClosureNo || closure.closureNo.padStart(10, "0"),
  };
  const read = await sapRequest(service, "GET", closurePath(key));
  if (read.status === 404)
    throw new DomainError(
      `Closure ${closure.closureNo} was not found in SAP.`,
      404,
    );
  if (read.status !== 200)
    throw new DomainError(
      `SAP did not return closure ${closure.closureNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`,
      read.status === 502 ? 503 : 502,
    );
  return { key, row: read.body };
}

/* The checker's decision: the rules on the workspace, then the row as SAP holds it now, still pending,
   PATCHed with its ETag (a 412 means someone decided first). Returns { closureNo, decision }. */
export async function decideClosure(s, u, b, { service }) {
  const closure = s.closures.find((c) => c.id === b.id);
  checkDecision(closure, b.decision, u.username, b.reference);
  const { key, row } = await readRow(service, closure);
  if (text(row.Zstatus) !== CLOSURE_CODE.pending)
    throw new DomainError(
      `Closure ${closure.closureNo} is no longer pending approval. Refresh the list.`,
      409,
    );
  const stamp = utcStamp();
  const approving = b.decision === "Approve";
  const res = await sapRequest(
    service,
    "PATCH",
    closurePath(key),
    "",
    {
      Zstatus: DECISION_CODE[b.decision],
      ...(text(b.reference) && {
        ZapprRemarks: text(b.reference).slice(0, 200),
      }),
      ...(approving && { ZapprBy: sapUser(u.username), ZapprOn: today() }),
      ChangedBy: sapUser(u.username),
      ChangedDate: stamp.date,
      ChangedTime: stamp.time,
    },
    { "if-match": row["@odata.etag"] || "*" },
  );
  if (res.status === 412)
    throw new DomainError(
      `Closure ${closure.closureNo} was changed in SAP while you decided. Refresh the list.`,
      409,
    );
  if (res.status < 200 || res.status > 299)
    throw new DomainError(
      `SAP did not take the decision on closure ${closure.closureNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      res.status === 502 ? 503 : 502,
    );
  return { closureNo: closure.closureNo, decision: b.decision };
}

/* The maker's resubmission of a closure the checker pushed back: the row, still Returned (04), back to Pending (01) with the
   maker's note as its initiation remarks, PATCHed with its ETag. Returns { closureNo }. */
export async function resubmitClosure(s, u, b, { service, check }) {
  const closure = s.closures.find((c) => c.id === b.id);
  checkResubmit(closure, b.reference);
  const owner = s.proposals.find((x) => x.id === closure.proposalId);
  if (owner) {
    if (!check)
      throw new DomainError(
        "The facility's dues could not be checked, so the closure was not resubmitted.",
        503,
      );
    checkClear(check, "The closure was not resubmitted");
  }
  const { key, row } = await readRow(service, closure);
  if (text(row.Zstatus) !== CLOSURE_CODE.returned)
    throw new DomainError(
      `Closure ${closure.closureNo} is no longer with the maker. Refresh the list.`,
      409,
    );
  const stamp = utcStamp();
  const res = await sapRequest(
    service,
    "PATCH",
    closurePath(key),
    "",
    {
      Zstatus: CLOSURE_CODE.pending,
      ZinitRemarks: text(b.reference).slice(0, 200),
      ChangedBy: sapUser(u.username),
      ChangedDate: stamp.date,
      ChangedTime: stamp.time,
    },
    { "if-match": row["@odata.etag"] || "*" },
  );
  if (res.status === 412)
    throw new DomainError(
      `Closure ${closure.closureNo} was changed in SAP meanwhile. Refresh the list.`,
      409,
    );
  if (res.status < 200 || res.status > 299)
    throw new DomainError(
      `SAP did not take the resubmission of closure ${closure.closureNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      res.status === 502 ? 503 : 502,
    );
  return { closureNo: closure.closureNo };
}

const failedWrite = (what, res) =>
  new DomainError(
    res.status === 502 || res.status === 504
      ? `SAP did not answer, so ${what} may or may not have been saved. ${odataErrorMessage(res.body)}`
      : `SAP did not take ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
    res.status === 502 || res.status === 504 ? 503 : 502,
  );

/* PATCH fields of the closure's row, with the ETag of the row as SAP holds it now (so a change made
   meanwhile, by a second runner, is a 412 and not overwritten). `by` is who SAP records as the changer. */
export async function updateClosure(service, closure, fields, by = "LAS") {
  const { key, row } = await readRow(service, closure);
  const stamp = utcStamp();
  const res = await sapRequest(
    service,
    "PATCH",
    closurePath(key),
    "",
    {
      ...fields,
      ChangedBy: sapUser(by),
      ChangedDate: stamp.date,
      ChangedTime: stamp.time,
    },
    { "if-match": row["@odata.etag"] || "*" },
  );
  if (res.status === 412)
    throw new DomainError(
      `Closure ${closure.closureNo} was changed in SAP by someone else meanwhile.`,
      409,
    );
  if (res.status < 200 || res.status > 299)
    throw failedWrite(`the update of closure ${closure.closureNo}`, res);
}

/* PATCH one security line of the closure (LasClosureLine, keyed by the row's keys and LineNum). */
export async function updateClosureLine(service, closure, lineNo, fields) {
  const path = `LasClosureLine(Zbukrs='${quote(closure.companyCode)}',ZclosureNo='${quote(closure.sapClosureNo || closure.closureNo.padStart(10, "0"))}',ZlineNo='${quote(lineNo)}')`;
  const res = await sapRequest(service, "PATCH", path, "", fields, {
    "if-match": "*",
  });
  if (res.status < 200 || res.status > 299)
    throw failedWrite(
      `the update of line ${lineNo} of closure ${closure.closureNo}`,
      res,
    );
}
