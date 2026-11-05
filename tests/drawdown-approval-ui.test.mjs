import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { lasDrawdownRecords } from "./helpers/sample-drawdowns.mjs";
import { pendingDrawdowns } from "../server/services/commands/loans.mjs";
import { drawingPower, valuation } from "../server/services/valuation.mjs";

/*
 * The checker's drawdown approval popup (Loan & Drawdowns → Approval Queue), in an
 * in-memory DOM: read-only cards with "–" for what is missing and DD MMM YYYY dates,
 * remarks required to reject, and Reject / Approve sending the same requestDecide the
 * review form sent. Not a visual check.
 */
const appBundle = () =>
  build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text);

// DD-MM-YYYY, as every date in the application is shown (human, 2026-11-03: utils/format.js).
const dmy = (iso) => iso.slice(0, 10).split("-").reverse().join("-");

test("checker's drawdown approval: read-only cards, remarks to reject, the same requestDecide", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole().sendTo(console),
  });
  const state = seed();
  const maker = { username: "maker", role: "maker" },
    checker = { username: "checker", role: "checker" };
  const p = state.proposals.find((x) => x.id === "P2026-002");
  const terms = { startDate: p.startDate, endDate: p.endDate, interestCategory: "1", rate: 9.25, frequency: "02", interestCalc: "4", monthEnd: "01" };
  // Two requests from the maker: one to reject, one to approve.
  const toReject = command(state, maker, "drawdownRequest", { proposalId: p.id, amount: 10000, productType: "23A", ...terms }).id;
  const toApprove = command(state, maker, "drawdownRequest", { proposalId: p.id, amount: 20000, ...terms, fees: [{ flowType: "1901", amount: 2500, date: p.startDate }] }).id;
  const sent = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user: checker });
    if (url === "/api/state") return ok(snapshot(state));
    // The Approval Queue's drawdowns, as the server builds them (simulation: LAS's requests).
    if (url === "/api/sap/drawdowns")
      return ok({
        source: "las",
        records: lasDrawdownRecords(state, {
          utilisation: (x) => valuation(state, x.id).outstanding,
          available: (x, r) => Math.max(0, drawingPower(state, x) - pendingDrawdowns(state, x.id)) + (r?.status === "Pending" ? r.amount : 0),
        }),
      });
    if (url === "/api/sap/fee-flow-types") return ok({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
    if (url === "/api/sap/drawdown-product-types") return ok({ records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }] });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      sent.push(b);
      return ok({ ok: true, ...command(state, checker, b.action, b.payload) });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const dialog = () => doc.querySelector("[role=dialog]");
  const button = (text) => [...dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const value = (label) =>
    [...dialog().querySelectorAll(".dd-approval dt")].filter((dt) => dt.textContent === label).map((dt) => dt.nextElementSibling.textContent);
  const open = async (id) => {
    await until(() => [...doc.querySelectorAll("button")].some((b) => /^Approval queue/.test(b.textContent)), "queue tab");
    [...doc.querySelectorAll("button")].find((b) => /^Approval queue/.test(b.textContent)).click();
    await until(() => doc.querySelector(`button[aria-label="Open ${id}"]`), "request row");
    doc.querySelector(`button[aria-label="Open ${id}"]`).click();
    await until(() => dialog(), "popup");
  };

  await open(toReject);
  // Request No: SAP's Drawdown Request ID where SAP holds one; in simulation the LAS reference, marked.
  const requestLink = doc.querySelector(`button[aria-label="Open ${toReject}"]`);
  assert.equal(requestLink.textContent, toReject);
  assert.ok([...requestLink.closest("tr").cells].some((cell) => cell.textContent === "LAS request; not in SAP"));
  const head = dialog().querySelector(".modal-head").textContent;
  assert.match(head, /Drawdown Approval/);
  assert.match(head, new RegExp(`${toReject}\\s*PENDING APPROVAL`));
  // Who raised it, when.
  assert.deepEqual(value("Maker / Created by"), ["maker"]);
  assert.deepEqual(value("Submitted on"), [dmy(state.requests.find((r) => r.id === toReject).createdAt)]);
  // The facility: no SAP company code on this seeded sanction, so "–", never blank.
  // The facility number only, never the LAS id in its place: this seeded application has
  // none, so "–", with the LAS application beside it.
  assert.deepEqual(value("Facility No"), ["–"]);
  assert.deepEqual(value("LAS application"), [p.id]);
  assert.deepEqual(value("Company Code"), ["–"]);
  assert.deepEqual(value("Facility Start"), [dmy(p.startDate)]);
  assert.deepEqual(value("Limit"), [new Intl.NumberFormat("en-IN").format(p.sanction)]);
  // The drawdown, read-only: no inputs but the remarks; SAP's product type name.
  await until(() => value("Product Type")[0] === "23A – Loan Txn: LAS", "product type name");
  assert.deepEqual(value("Drawdown Amount"), ["10,000"]);
  assert.deepEqual(value("Start Date"), [dmy(p.startDate)]);
  assert.deepEqual(value("Interest Rate"), ["9.25%"]);
  // SAP's codes shown as their labels.
  assert.deepEqual(value("Interest Frequency"), ["Quarterly"]);
  assert.deepEqual(value("Calculation Method"), ["ACT/366"]);
  assert.deepEqual(value("Interest Category"), ["Fixed"]);
  assert.deepEqual(value("Month End"), ["Yes"]);
  assert.equal(dialog().querySelectorAll(".dd-approval input").length, 0);
  assert.equal(dialog().querySelectorAll(".dd-approval textarea").length, 1);
  // No fee: the remarks alone, full width, not in the fees' row.
  assert.equal(dialog().querySelector(".dd-bottom"), null);
  assert.ok(dialog().querySelector(".dd-approval > .dd-remarks"));
  for (const gone of ["Repayment", "Fees", "Reference", "Beneficiary"])
    assert.ok(!dialog().textContent.includes(gone), `${gone} is not shown`);
  // No blank value: a missing one reads "–". Only a figure of 0 reads blank (human, 2026-11-03).
  for (const dd of dialog().querySelectorAll(".dd-approval dd"))
    if (!/^(Drawdown Amount|Available|Limit|Utilised)$/.test(dd.previousElementSibling?.textContent.trim() || ""))
      assert.notEqual(dd.textContent.trim(), "", "no blank value");
  // Footer: Close | Drawdown memo | Reject | Pushback | Approve.
  assert.deepEqual([...dialog().querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim()), ["Close", "Drawdown memo", "Reject", "Pushback", "Approve"]);

  // Reject without remarks: an inline error, nothing sent.
  button("Reject").click();
  await until(() => /Enter the checker remarks/.test(dialog().textContent), "remarks error");
  assert.equal(sent.length, 0);
  const remarks = dialog().querySelector(".dd-approval textarea");
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(remarks, "Collateral to be re-checked");
  remarks.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  button("Reject").click();
  await until(() => !dialog(), "closed after reject");
  assert.deepEqual(sent[0], { action: "requestDecide", payload: { id: toReject, decision: "Reject", reason: "Collateral to be re-checked" } });
  assert.equal(state.requests.find((r) => r.id === toReject).status, "Rejected");

  // Approve needs no remarks; legacy-style terms without a product type show "–".
  await open(toApprove);
  assert.deepEqual(value("Product Type"), ["–"]);
  // The maker's Fee/Charge, shown to the checker: code and SAP's name, amount, date, not yet posted.
  const fees = () => [...dialog().querySelectorAll('table[aria-label="Fees and charges"] tbody tr')].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  await until(() => fees()[0]?.[0] === "1901 - Loan: Processing Fees", "fee shown");
  assert.deepEqual(fees(), [["1901 - Loan: Processing Fees", "2,500", dmy(p.startDate), "Posted on approval"]]);
  // Fees & Charges and the Checker Remarks on one row, the fees first; the fees table compact.
  const bottom = dialog().querySelector(".dd-approval > .dd-bottom");
  assert.ok(bottom, "fees and remarks share a row");
  assert.deepEqual([...bottom.children].map((c) => c.classList.contains("dd-fees") ? "fees" : c.classList.contains("dd-remarks") ? "remarks" : c.className), ["fees", "remarks"]);
  assert.ok(bottom.querySelector(".fee-summary-compact"), "compact fees table");
  assert.equal(bottom.querySelectorAll("textarea").length, 1);
  button("Approve").click();
  await until(() => !dialog(), "closed after approve");
  assert.deepEqual(sent[1], { action: "requestDecide", payload: { id: toApprove, decision: "Approve", reason: "" } });
  assert.equal(state.requests.find((r) => r.id === toApprove).status, "Approved");
  dom.window.close();
});
