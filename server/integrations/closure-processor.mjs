/*
 * The steps of a loan closure after the checker's approval (human, 2026-11-17; spec docs/LOAN-CLOSURE.md).
 * A server timer takes every approved closure (status 02) through them in order, each resumable from the
 * row SAP holds, so a restart or a failure repeats nothing that is done:
 *
 *   1 pledge      Asks TPI to unpledge the facility (POST request-unpledge, SanctionNo = the SAP SrNo), once;
 *                 TPI's users complete it and TPI sends nothing back, so LAS reads TPI's pledging list each
 *                 run until every line of the record reads "Unpledged" (tpi-pledging.mjs unpledgeState).
 *   2 collateral  One TRM sale deal (SecurityDeal, SaleTransactionType 200) per line, at the units and price of its
 *                 purchase deal as SAP holds it (integrations/sap/security-deal.mjs createSaleDeal), so the position nets
 *                 to zero. Each deal's number goes on its closure line (ZsaleTransaction): a retry skips a line that has
 *                 one, and tries a failed line again. A line whose request got no answer is NOT tried again (SAP may have
 *                 made the deal): it is left for operations to check. In the dev simulation (CLOSURE_SIMULATION) the sale
 *                 is simulated (SIM… numbers).
 *   3 documents   The Loan Closure Letter and the No Dues Certificate, built from the same model the maker
 *                 previewed (closureDocuments), emailed to the customer once (ZmailedOn) and filed in SAP DMS
 *                 once each (ZdmsRef, ZdmsCert).
 *   4 cibil       Marked updated; the bureau submission is to be built.
 *
 * Then the row is Completed (05) and the facility is Closed. A step that fails is shown in its note (state
 * Failed) and tried again by the next run: a failure never undoes an earlier step. Never two runs at once
 * in a process; across processes the row's ETag settles it (a 412 is a skipped run, not an error).
 *
 * Everything outside is injected (`deps`), so the steps run in tests on stand-ins; runClosureProcessor
 * wires the real ones.
 */
import { DomainError } from "../services/errors.mjs";
import { CLOSURE_CODE, STEP_CODE, stepField } from "../services/closure.mjs";
import { CLOSURE_STATUS, CLOSURE_STEPS, STEP_STATE } from "../../src/utils/closure.js";
import { closureDocuments, closureDocumentsNotice, customerMail, mailClosure, mailNote } from "./approval-mail.mjs";
import { collateralUnpledgedNotice } from "./event-notices.mjs";
import { tellCustomer } from "./portal-tell.mjs";
import { readPledging, requestUnpledge, unpledgeState } from "./tpi-pledging.mjs";
import { readClosures, updateClosure, updateClosureLine } from "./sap/loan-closure.mjs";
import { optionalSapService, sapService } from "./sap/customer.mjs";
import { sapStamp } from "./sap/loan-sanction.mjs";
import { createSaleDeal } from "./sap/security-deal.mjs";
import { today } from "../services/validation.mjs";
import { closureStepsOnly, simulatedPledgingList, simulatedRequestUnpledge } from "./sap/closure-sim.mjs";

const text = (v) => String(v ?? "").trim();
const STEP_CODE_OF = { [STEP_STATE.pending]: STEP_CODE.pending, [STEP_STATE.running]: STEP_CODE.running, [STEP_STATE.done]: STEP_CODE.done, [STEP_STATE.failed]: STEP_CODE.failed };
const SIM_PREFIX = "SIM";

/* The simulated sale number of a closure's line: SIM + closure (5) + line (3), 11 of the 13 characters SAP keeps. */
export const simulatedSaleNo = (closure, lineNo) =>
  `${SIM_PREFIX}${String(closure.closureNo).padStart(5, "0").slice(-5)}${String(Number(lineNo) || 0).padStart(3, "0").slice(-3)}`;

/* A step's three fields in the row. `at` is set only for Done. */
const stepFields = (key, status, note, at) => ({
  [stepField(key, "Status")]: STEP_CODE_OF[status],
  [stepField(key, "Note")]: text(note).slice(0, 200),
  ...(status === STEP_STATE.done && { [stepField(key, "At")]: (at || new Date()).toISOString() }),
});

/* ---- The steps. Each returns { status: Done | Running | Failed, note, fields? }: `fields` are extra row
   fields to save with it (the documents step's own record). ---- */

async function pledgeStep(closure, p, deps) {
  const srNo = text(p.sapSrNo);
  const state = unpledgeState(await deps.readPledging({ fresh: true, srNo, lineCount: closure.lines.length }), srNo);
  if (!state.found) return { status: STEP_STATE.failed, note: `TPI holds no pledging record for Request Id ${srNo}, so there is nothing to unpledge.` };
  if (state.unpledged) return { status: STEP_STATE.done, note: `TPI shows all ${state.lines} line${state.lines === 1 ? "" : "s"} Unpledged.` };
  // Running means the request was made: ask once, then only wait.
  if (closure.steps.pledge.status !== STEP_STATE.running) {
    await deps.requestUnpledge(srNo);
    return { status: STEP_STATE.running, note: `Unpledge requested from TPI; waiting for its users to complete it (${state.waiting} of ${state.lines} lines still pledged).` };
  }
  return { status: STEP_STATE.running, note: `Waiting for TPI: ${state.waiting} of ${state.lines} lines still pledged.` };
}

/* A line's note that says SAP may have made its deal: never tried again on its own. */
const UNKNOWN = "Outcome unknown: ";
const maybeMade = (e) => e?.status === 503 && /may still have created/i.test(e.message || "");

async function collateralStep(closure, p, deps) {
  const posted = [];
  const problems = [];
  for (const line of closure.lines) {
    const label = `security ${line.securityClass || line.lineNo}`;
    if (line.saleTransaction) continue;
    if (text(line.note).startsWith(UNKNOWN)) {
      problems.push(`${label}: ${text(line.note)}`);
      continue;
    }
    try {
      const number = text(await deps.sell({ p, closure, line }));
      if (!number) throw new DomainError("SAP gave no number for the sale deal.", 502);
      await deps.updateLine(closure, line.lineNo, { ZsaleTransaction: number, ZsaleStatus: STEP_CODE.done, ZerrorMsg: deps.sim?.has("sale") ? "Simulated sale: not posted to SAP" : "" });
      posted.push(number);
    } catch (e) {
      const note = `${maybeMade(e) ? UNKNOWN : ""}${e.message}`.slice(0, 200);
      await deps.updateLine(closure, line.lineNo, { ZsaleStatus: STEP_CODE.failed, ZerrorMsg: note }).catch(() => {});
      problems.push(`${label}: ${note}`);
    }
  }
  if (problems.length) return { status: STEP_STATE.failed, note: `Sale not posted for ${problems.join("; ")}` };
  const all = closure.lines.map((l) => l.saleTransaction).filter(Boolean).concat(posted);
  return {
    status: STEP_STATE.done,
    note: deps.sim?.has("sale")
      ? `Simulated: no sale deal was posted to SAP; ${all.length} line${all.length === 1 ? "" : "s"} marked sold at purchase price with a simulated number (${SIM_PREFIX}…).`
      : `Sale deals posted at purchase price: ${all.join(", ") || "none needed"}.`,
  };
}

async function documentsStep(closure, p, deps) {
  const { documents } = closureDocuments(p, closure);
  const fields = {};
  const notes = [];
  if (!closure.mailedAt) {
    const mail = await deps.mail({ p, documents, closure });
    if (!mail.sent) return { status: STEP_STATE.failed, note: `The customer was not emailed: ${mail.error}` };
    fields.ZmailedOn = new Date().toISOString();
    notes.push(mail.mode === "simulated" ? "Simulated: the customer was not emailed." : mailNote(mail, "Loan Closure Letter and No Dues Certificate"));
  }
  // The mail is on record before the DMS copy is tried, so a DMS failure never repeats the email.
  if (fields.ZmailedOn) await deps.save(closure, fields);
  const stored = { letter: closure.letterDocNo, certificate: closure.certificateDocNo };
  const names = { letter: "ZdmsRef", certificate: "ZdmsCert" };
  for (const d of documents) {
    if (stored[d.key]) continue;
    try {
      const number = text(await deps.store({ p, closure, document: d }));
      if (!number) throw new DomainError(`SAP DMS stored the ${d.title} but gave no document number.`, 502);
      fields[names[d.key]] = number;
      await deps.save(closure, { [names[d.key]]: number });
    } catch (e) {
      return { status: STEP_STATE.failed, note: `${notes.join(" ")} The ${d.title} was not filed in SAP DMS: ${e.message}`.trim(), fields: {} };
    }
  }
  notes.push(deps.sim?.has("dms") ? "Simulated: the documents were not filed in SAP DMS." : "Both documents are filed in SAP DMS.");
  return { status: STEP_STATE.done, note: notes.join(" "), fields: {} };
}

async function cibilStep() {
  return { status: STEP_STATE.done, note: "Marked updated; the bureau submission is to come." };
}

const STEPS = { pledge: pledgeStep, collateral: collateralStep, documents: documentsStep, cibil: cibilStep };

/*
 * One pass over an approved closure: each step not yet Done, in order, stopping at the first that is not.
 * Saves a step's state only when it changed (a poll that sees the same thing writes nothing). Returns the
 * step it stopped at and its state, or { completed: true }.
 */
export async function processClosure(closure, p, deps) {
  const cur = { ...closure, steps: { ...closure.steps } };
  for (const { key } of CLOSURE_STEPS) {
    if (cur.steps[key].status === STEP_STATE.done) continue;
    let result;
    try {
      result = await STEPS[key](cur, p, deps);
    } catch (e) {
      result = { status: STEP_STATE.failed, note: e.message };
    }
    const before = cur.steps[key];
    if (result.status !== before.status || text(result.note) !== text(before.note)) {
      await deps.save(cur, stepFields(key, result.status, result.note, deps.now?.()));
      cur.steps[key] = { status: result.status, note: result.note, at: before.at };
      // The pledge cancelled: the customer's Notification Center is told, with its Collateral Release Advice (never part of the step).
      if (key === "pledge" && result.status === STEP_STATE.done) void deps.tell?.(cur, p, key);
    }
    if (result.status !== STEP_STATE.done) return { stoppedAt: key, status: result.status, note: result.note };
  }
  await deps.save(cur, { Zstatus: CLOSURE_CODE.completed, ZclosedOn: new Date().toISOString().slice(0, 10) });
  return { completed: true };
}

const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");
/* The facility's own collateral line a closure line stands for: by its T003 line number, else by security and quantity. */
function collateralLineOf(p, line) {
  const held = (p.collateralLines || []).filter((l) => l.transaction);
  return (
    (unpadded(line.collLineNo) && held.find((l) => unpadded(l.lineNo) === unpadded(line.collLineNo))) ||
    held.find((l) => text(l.securityClass) === text(line.securityClass) && Number(l.quantity) === Number(line.quantity))
  );
}

let running = false;

/* The outside steps the dev simulation can stand in for: TPI's unpledge, the sale, the email, the DMS filing. */
export const SIMULABLE_STEPS = ["tpi", "sale", "mail", "dms"];
/* CLOSURE_SIM_STEPS (dev only): which of them are simulated while the closure service is (CLOSURE_SIMULATION). A comma list
   of tpi, sale, mail, dms; "none" for none; unset (or nothing recognised) for all, as before. */
export function simulatedSteps(value) {
  const raw = text(value).toLowerCase();
  if (!raw) return new Set(SIMULABLE_STEPS);
  if (raw === "none") return new Set();
  const named = raw.split(/[\s,]+/).filter((n) => SIMULABLE_STEPS.includes(n));
  return new Set(named.length ? named : SIMULABLE_STEPS);
}

/* DEV ONLY (sap/closure-sim.mjs, CLOSURE_SIMULATION): the closure rows are the simulated service's (the same calls as
   SAP's), and each step in `steps` is stood in for (default all): the others are real, as in realDeps. */
export function simulatedDeps(service, steps = new Set(SIMULABLE_STEPS)) {
  return {
    ...realDeps(service),
    sim: steps,
    ...(steps.has("tpi") && {
      readPledging: async ({ srNo, lineCount }) => simulatedPledgingList(srNo, lineCount),
      requestUnpledge: async (srNo) => simulatedRequestUnpledge(srNo),
    }),
    ...(steps.has("mail") && { mail: async () => ({ sent: true, mode: "simulated", to: "(simulated)", toFromSap: false }) }),
    ...(steps.has("sale") && { sell: async ({ closure, line }) => simulatedSaleNo(closure, line.lineNo) }),
    ...(steps.has("dms") && {
      store: async ({ closure, document }) => `SIMDMS${String(closure.closureNo).padStart(4, "0")}${document.key === "letter" ? "L" : "C"}`,
    }),
  };
}

/* The dependencies for `service`: the real ones, except what the dev simulation stands in for. */
function liveDeps(service) {
  return service.simulated || closureStepsOnly(process.env.CLOSURE_SIMULATION) ? simulatedDeps(service, simulatedSteps(process.env.CLOSURE_SIM_STEPS)) : realDeps(service);
}

/* The real dependencies. */
function realDeps(service) {
  return {
    sim: new Set(),
    readPledging,
    requestUnpledge,
    // The sale of one closure line: the collateral line of the facility it stands for, its purchase deal read back from SAP.
    sell: async ({ p, line }) => {
      const l = collateralLineOf(p, line);
      if (!l) throw new DomainError(`The collateral line of security ${line.securityClass} was not found on the facility.`, 409);
      return (await createSaleDeal(p, l, l.transaction, sapService("trmSecDeal"), today())).number;
    },
    // The Notification Center is told with the email (closureDocumentsNotice): the closure's documents show there as emailed.
    tell: (closure, p) => tellCustomer(p.partner, collateralUnpledgedNotice(p, closure, "LAS")),
    mail: (m) => customerMail(() => mailClosure(m, { bp: sapService("bp") }), 30000, closureDocumentsNotice(m.p, m.closure, "LAS")),
    // Filing in SAP DMS (closure-dms.mjs), loaded when needed: it needs services only a closure uses.
    store: async (m) => (await import("./sap/closure-dms.mjs")).storeClosureDocument(m),
    save: (closure, fields) => updateClosure(service, closure, fields),
    updateLine: (closure, lineNo, fields) => updateClosureLine(service, closure, lineNo, fields),
  };
}

/* One run: every approved closure through its steps. { skipped } without SAP's closure service. */
export async function runClosureProcessor({ deps, loadWorkspace } = {}) {
  const service = optionalSapService("lasClosure");
  if (!service) return { skipped: "SAP's closure service (lasClosure) is not set up." };
  if (running) return { skipped: "A run is already under way." };
  running = true;
  try {
    const open = (await readClosures(service, sapStamp)).filter((c) => c.status === CLOSURE_STATUS.running);
    if (!open.length) return { processed: [] };
    const s = await (loadWorkspace || (async () => (await import("../workspace/sap-workspace.mjs")).loadWorkspace()))();
    const used = deps || liveDeps(service);
    const processed = [];
    for (const closure of open) {
      const p = s.proposals.find((x) => x.id === closure.proposalId);
      if (!p) {
        console.error(`CLOSURE_PROCESSOR facility ${closure.proposalId} of closure ${closure.closureNo} was not found`);
        continue;
      }
      try {
        processed.push({ closure: closure.closureNo, ...(await processClosure(closure, p, used)) });
      } catch (e) {
        if (e.status !== 409) console.error(`CLOSURE_PROCESSOR closure ${closure.closureNo}: ${e.message}`);
        processed.push({ closure: closure.closureNo, error: e.message });
      }
    }
    return { processed };
  } finally {
    running = false;
  }
}

/* A run now, without waiting for the next tick (after an Approve). Never throws; off under node --test. */
export function kickClosureProcessor({ env = process.env, log = console } = {}) {
  if (text(env.CLOSURE_PROCESSOR).toLowerCase() === "off" || env.NODE_TEST_CONTEXT) return;
  setImmediate(() => runClosureProcessor().catch((e) => log.error(`CLOSURE_PROCESSOR_FAILED ${e.message}`)));
}

/*
 * Starts the timer in this process (server/index.mjs): a first run shortly after start (the catch-up),
 * then every CLOSURE_POLL_SECONDS (default 60: TPI's users complete the unpledge whenever they do).
 * Off when CLOSURE_PROCESSOR is "off", under node --test, and without SAP's closure service. Returns a
 * stop function, or null when not started.
 */
export function startClosureProcessor({ env = process.env, log = console } = {}) {
  if (text(env.CLOSURE_PROCESSOR).toLowerCase() === "off" || env.NODE_TEST_CONTEXT) return null;
  // Defined but unusable (no SAP password yet): off, said once, never a crash at start-up.
  let closureService;
  try {
    closureService = optionalSapService("lasClosure");
  } catch (e) {
    log.error(`CLOSURE_PROCESSOR off: ${e.message}`);
    return null;
  }
  if (!closureService) return null;
  const every = Math.max(15, Number(env.CLOSURE_POLL_SECONDS) || 60) * 1000;
  const tick = () =>
    runClosureProcessor()
      .then((r) => r.processed?.length && log.log(`CLOSURE_PROCESSOR ${r.processed.map((x) => `${x.closure}:${x.completed ? "completed" : x.stoppedAt || "error"}`).join(" ")}`))
      .catch((e) => log.error(`CLOSURE_PROCESSOR_FAILED ${e.message}`));
  const first = setTimeout(tick, 20000);
  first.unref();
  const timer = setInterval(tick, every);
  timer.unref();
  log.log(`Loan closure steps: every ${every / 1000} s`);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
