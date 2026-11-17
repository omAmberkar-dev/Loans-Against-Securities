import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";
import {
  CLOSURE_STATUS,
  STEP_STATE,
  closureEligibility,
  closureOf,
  closureProgress,
} from "../src/utils/closure.js";
import {
  closureDocumentModel,
  closureLetterFileName,
  closureLetterPdf,
  noDuesCertificatePdf,
  noDuesFileName,
} from "../src/pages/closure/closureDocuments.js";

/*
 * Loan Closure's screens (human, 2026-11-17): who is offered closure, how a closure reads, the two
 * documents (draft until issued), and what the facility popup shows. The server's commands and the
 * SAP closure table are not built yet: these tests run on the data contract in src/utils/closure.js.
 */
const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
const shown = (pdf) => [...latin1(pdf).matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\([\\()])/g, "$1"));

const P = {
  id: "9990/42",
  stage: 80,
  sapSrNo: "00000042",
  companyCode: "9990",
  partner: "0700000607",
  partnerDesc: "Grand Meridian International Capital",
  sanctionNo: "0000100440",
  sanction: 2500000,
  currency: "INR",
  startDate: "2026-04-01",
  endDate: "2027-03-31",
  collateralLines: [{ securityClass: "400118", name: "Reliance Industries", isin: "INE002A01018", quantity: 40 }],
};
const closure = (over = {}) => ({ id: "C1", proposalId: P.id, status: CLOSURE_STATUS.pending, initiatedBy: "maker", initiatedOn: "2026-11-17", ...over });

test("closure is offered only on an active facility with no dues, and an excess says refund first", () => {
  assert.equal(closureEligibility(P, { dues: 0, excess: 0 }).canInitiate, true);
  // Dues: no button and nothing said.
  assert.deepEqual(closureEligibility(P, { dues: 100.5, excess: 0 }), { canInitiate: false, excess: 0, notice: "" });
  // Excess: no button, and the refund notice.
  const owed = closureEligibility(P, { dues: 0, excess: 250 });
  assert.equal(owed.canInitiate, false);
  assert.equal(owed.excess, 250);
  assert.match(owed.notice, /Refund it before the facility can be closed/);
  // Principal still owed, though SAP holds no flows for it: outside the flow, silently.
  assert.deepEqual(closureEligibility(P, { dues: 0, principal: 145000, excess: 0, futureFlows: false }), { canInitiate: false, excess: 0, notice: "" });
  // Flows still ahead: outside the closure flow, silently, even with an excess (a refund would not let it close).
  assert.deepEqual(closureEligibility(P, { dues: 0, excess: 0, futureFlows: true }), { canInitiate: false, excess: 0, notice: "" });
  assert.deepEqual(closureEligibility(P, { dues: 0, excess: 250, futureFlows: true }), { canInitiate: false, excess: 0, notice: "" });
  // No dues check from the server yet: never a guess.
  assert.equal(closureEligibility(P, undefined).canInitiate, false);
  // Not active, or a closure already open.
  assert.equal(closureEligibility({ ...P, stage: 85 }, { dues: 0, excess: 0 }).canInitiate, false);
  assert.equal(closureEligibility(P, { dues: 0, excess: 0 }, closure()).canInitiate, false);
  // A rejected closure does not stop the next one.
  assert.equal(closureEligibility(P, { dues: 0, excess: 0 }, closure({ status: CLOSURE_STATUS.rejected })).canInitiate, true);
});

test("a facility's closure is its open one, else its latest", () => {
  assert.equal(closureOf(P, []), undefined);
  const rejected = closure({ id: "C1", status: CLOSURE_STATUS.rejected });
  const open = closure({ id: "C2" });
  assert.equal(closureOf(P, [rejected, open]).id, "C2");
  assert.equal(closureOf(P, [rejected]).id, "C1");
  assert.equal(closureOf(P, [{ ...open, proposalId: "other" }]), undefined);
});

test("progress counts the steps that are done", () => {
  const c = closure({
    status: CLOSURE_STATUS.running,
    steps: { pledge: { status: STEP_STATE.done }, collateral: { status: STEP_STATE.running } },
  });
  assert.equal(closureProgress(c), "1 of 4 steps done");
  assert.equal(closureProgress(closure()), CLOSURE_STATUS.pending);
});

test("the documents are final from Initiate: one model for the maker's preview, the checker and the email", () => {
  // The maker's preview (no closure yet) dates them today; once initiated, the day it was initiated.
  const preview = closureDocumentModel({ ...P, collateralLines: [{ ...P.collateralLines[0], transaction: "71000055" }] }, undefined, { today: "2026-11-17" });
  const stored = closureDocumentModel({ ...P, collateralLines: [{ ...P.collateralLines[0], transaction: "71000055" }] }, closure({ initiatedOn: "2026-11-17" }), { today: "2026-11-25" });
  assert.deepEqual(stored, preview, "what the maker saw is what the checker and the customer get, whatever day it is later");
  assert.equal("draft" in stored, false);
  assert.equal(stored.sanctionNo, "100440");
  assert.equal(stored.customerNo, "700000607");
  assert.equal(closureLetterFileName(stored), "Loan_Closure_Letter_100440.pdf");
  assert.equal(noDuesFileName(stored), "No_Dues_Certificate_100440.pdf");
  assert.deepEqual(Buffer.from(closureLetterPdf(stored)), Buffer.from(closureLetterPdf(preview)), "identical bytes");

  const letter = shown(closureLetterPdf(stored)).join("\n");
  assert.match(letter, /Loan Closure Letter/);
  assert.doesNotMatch(letter, /DRAFT/);
  assert.match(letter, /17-11-2026/);
  assert.match(letter, /Reliance Industries|400118/);
  assert.match(letter, /INE002A01018/);
  assert.match(letter, /2,500,000|25,00,000\.00/);

  const cert = shown(noDuesCertificatePdf(stored)).join("\n");
  assert.match(cert, /No Dues Certificate/);
  assert.doesNotMatch(cert, /DRAFT/);
  assert.match(cert, /Outstanding/);

  // Only the lines with a purchase deal are listed, as Initiate writes them.
  const none = closureDocumentModel(P, closure(), { today: "2026-11-17" });
  assert.deepEqual(none.securities, []);
});

/* The components, rendered to static HTML on a stand-in workspace. */
async function components() {
  const { outputFiles } = await build({
    stdin: {
      contents: 'export * from "./src/modals/details/ClosureSection.jsx"; export { WorkspaceContext } from "./src/context/WorkspaceContext.jsx";',
      resolveDir: process.cwd(),
      loader: "js",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    external: ["react", "react-dom", "react-dom/server"],
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    logLevel: "silent",
  });
  const require = createRequire(import.meta.url);
  const module = { exports: {} };
  new Function("require", "module", "exports", outputFiles[0].text)(require, module, module.exports);
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { WorkspaceContext } = module.exports;
  const calls = [];
  const workspace = { form: (...args) => calls.push(args), customer: () => ({ name: "Grand Meridian" }) };
  const html = (element) => renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value: workspace }, element));
  return { ...module.exports, createElement, html, calls };
}

test("the closure tab shows status, steps and both documents; steps wait for approval", async () => {
  const { ClosureSection, createElement, html } = await components();
  const pending = html(createElement(ClosureSection, { p: P, closure: closure() }));
  assert.match(pending, /Pending Approval/);
  assert.match(pending, /Pledge Cancellation \(TPI\)/);
  assert.match(pending, /Collateral Update in SAP/);
  assert.match(pending, /CIBIL Update/);
  assert.equal((pending.match(/Awaiting Approval/g) || []).length, 4);
  assert.match(pending, /Loan Closure Letter/);
  assert.match(pending, /No Dues Certificate/);
  assert.match(pending, /Final: as the customer|Loan Closure Letter/);
  assert.doesNotMatch(pending, /Drafts:/);

  const running = html(
    createElement(ClosureSection, {
      p: P,
      closure: closure({
        status: CLOSURE_STATUS.running,
        approvedBy: "checker",
        approvedOn: "2026-11-17",
        steps: { pledge: { status: STEP_STATE.done }, collateral: { status: STEP_STATE.failed, note: "SAP refused the deal for 400118" } },
      }),
    }),
  );
  assert.match(running, /1 of 4 steps done/);
  assert.match(running, /SAP refused the deal for 400118/);
  assert.doesNotMatch(running, /Awaiting Approval/);
});

test("the maker's button shows only with no dues; an excess shows the refund notice; the checker decides a pending closure", async () => {
  const { ClosureOffer, ClosureDecision, createElement, html } = await components();
  const button = (eligibility) => html(createElement(ClosureOffer, { p: P, eligibility }));
  assert.match(button({ canInitiate: true, excess: 0, notice: "" }), /Initiate Closure/);
  assert.equal(button({ canInitiate: false, excess: 0, notice: "" }), "");
  const owed = button({ canInitiate: false, excess: 250, notice: "The customer has an excess balance on this facility. Refund it before the facility can be closed." });
  assert.match(owed, /Refund it before the facility can be closed/);
  assert.doesNotMatch(owed, /Initiate Closure/);

  const decision = html(createElement(ClosureDecision, { closure: closure() }));
  assert.match(decision, /Reject[\s\S]*Pushback[\s\S]*Approve/);
  assert.equal(html(createElement(ClosureDecision, { closure: closure({ status: CLOSURE_STATUS.running }) })), "");
  assert.equal(html(createElement(ClosureDecision, { closure: undefined })), "");
});
