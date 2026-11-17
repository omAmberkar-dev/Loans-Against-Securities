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
 * in-memory DOM: read-only cards with "–" for what is missing and DD-MM-YYYY dates, two
 * sub-tabs (Drawdown Details, Fees & Charges), remarks asked for in their own pop-up only when
 * Reject or Pushback is clicked, and Reject / Approve sending the same requestDecide the review
 * form sent. Not a visual check.
 */
const appBundle = () =>
  build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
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
  const terms = { startDate: p.startDate, endDate: p.endDate, interestCategory: "1", rate: 9.25, frequency: "01", interestCalc: "4", monthEnd: "01", repaymentType: "02" };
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
  const remarksDialog = () => [...doc.querySelectorAll("[role=dialog]")].find((d) => d.querySelector(".remarks-dialog"));
  const tab = (name) => [...dialog().querySelectorAll('[role="tab"]')].find((t) => t.textContent.replace(/\d+$/, "").trim() === name);
  const panel = (name) => dialog().querySelector(`[role="tabpanel"][aria-label="${name}"]`);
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
  // The card's, and the Principal Repayment Schedule tab's interest details (human, 2026-11-11).
  assert.deepEqual(value("Interest Rate"), ["9.25%", "9.25% a year"]);
  // SAP's codes shown as their labels.
  assert.deepEqual(value("Interest Frequency"), ["Monthly", "Monthly"]); // the card and the schedule tab, as the rate
  assert.deepEqual(value("Calculation Method"), ["ACT/366"]);
  assert.deepEqual(value("Interest Category"), ["Fixed", "Fixed"]); // the card and the schedule tab
  assert.deepEqual(value("Month End"), ["Yes"]);
  // Read-only, and no remarks box in the view (human, 2026-11-05): it is asked for on Reject / Pushback.
  assert.equal(dialog().querySelectorAll(".dd-approval input").length, 0);
  assert.equal(dialog().querySelectorAll(".dd-approval textarea").length, 0);
  // Three sub-tabs: Drawdown Details (open), Fees & Charges and Repayment Schedule (human, 2026-11-06).
  assert.deepEqual([...dialog().querySelectorAll('.dd-approval [role="tab"]')].map((t) => t.textContent), ["Drawdown Details", "Fees & Charges", "Principal Repayment Schedule"]);
  assert.ok(panel("Principal Repayment Schedule").hidden);
  assert.match(panel("Principal Repayment Schedule").textContent, /Principal Repayment Schedule \(Bullet\)Bullet: the whole principal of 10,000 is repaid on the end date/);
  assert.equal(tab("Drawdown Details").getAttribute("aria-selected"), "true");
  assert.ok(!panel("Drawdown Details").hidden && panel("Fees & Charges").hidden);
  assert.ok(panel("Drawdown Details").textContent.includes("Interest Details"));
  assert.ok(!panel("Drawdown Details").textContent.includes("Fees"), "no fees on the details tab");
  // No fee: its tab says so.
  assert.match(panel("Fees & Charges").textContent, /No fees or charges on this drawdown/);
  // The fields removed from this view stay gone (the Principal Repayment Type is a new one).
  const labels = [...dialog().querySelectorAll(".dd-approval dt")].map((dt) => dt.textContent.trim());
  for (const gone of ["Repayment", "Repayment Mode", "Reference", "Beneficiary"])
    assert.ok(!labels.includes(gone), `${gone} is not shown`);
  assert.ok(!dialog().textContent.includes("Beneficiary") && !dialog().textContent.includes("Reference"));
  assert.ok(labels.includes("Principal Repayment Type"));
  // No blank value: a missing one reads "–". Only a figure of 0 reads blank (human, 2026-11-03).
  for (const dd of dialog().querySelectorAll(".dd-approval dd"))
    if (!/^(Drawdown Amount|Available|Limit|Utilised)$/.test(dd.previousElementSibling?.textContent.trim() || ""))
      assert.notEqual(dd.textContent.trim(), "", "no blank value");
  // Footer: Close | Drawdown memo | Reject | Pushback | Approve.
  assert.deepEqual([...dialog().querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim()), ["Close", "Drawdown memo", "Reject", "Pushback", "Approve"]);

  // Reject opens the remarks pop-up over the view; nothing is sent yet.
  button("Reject").click();
  await until(() => remarksDialog(), "remarks pop-up");
  assert.match(remarksDialog().querySelector(".modal-head").textContent, /Reject drawdown/);
  assert.equal(sent.length, 0);
  const inPopup = (text) => [...remarksDialog().querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  // Cancel closes it alone; the view stays, nothing sent.
  inPopup("Cancel").click();
  await until(() => !remarksDialog(), "remarks pop-up closed");
  assert.ok(dialog(), "the drawdown view stays open");
  assert.equal(sent.length, 0);
  button("Reject").click();
  await until(() => remarksDialog(), "remarks pop-up again");
  // Submitted empty: required, said in the pop-up, nothing sent.
  inPopup("Reject").click();
  await until(() => /Enter the remarks to reject/.test(remarksDialog().textContent), "remarks required");
  assert.equal(sent.length, 0);
  const remarks = remarksDialog().querySelector("textarea");
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(remarks, "Collateral to be re-checked");
  remarks.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  inPopup("Reject").click();
  await until(() => !dialog(), "closed after reject");
  assert.deepEqual(sent[0], { action: "requestDecide", payload: { id: toReject, decision: "Reject", reason: "Collateral to be re-checked" } });
  assert.equal(state.requests.find((r) => r.id === toReject).status, "Rejected");

  // Approve needs no remarks; legacy-style terms without a product type show "–".
  await open(toApprove);
  assert.deepEqual(value("Product Type"), ["–"]);
  // The maker's Fee/Charge, on its own tab (counted on it): code and SAP's name, amount, date, not yet posted.
  assert.equal(tab("Fees & Charges").textContent, "Fees & Charges1");
  assert.ok(panel("Fees & Charges").hidden);
  tab("Fees & Charges").click();
  await until(() => !panel("Fees & Charges").hidden && panel("Drawdown Details").hidden, "fees tab");
  const fees = () => [...dialog().querySelectorAll('table[aria-label="Fees and charges"] tbody tr')].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  await until(() => fees()[0]?.[0] === "1901 - Loan: Processing Fees", "fee shown");
  assert.deepEqual(fees(), [["1901 - Loan: Processing Fees", "2,500.00", dmy(p.startDate), "Posted on approval"]]);
  // The tab is compact: short rows, not stretched across the dialog.
  assert.ok(panel("Fees & Charges").querySelector(".fee-summary-compact"), "compact fees table");
  // Approve needs no remarks: no pop-up, sent at once.
  button("Approve").click();
  assert.equal(remarksDialog(), undefined);
  await until(() => !dialog(), "closed after approve");
  assert.deepEqual(sent[1], { action: "requestDecide", payload: { id: toApprove, decision: "Approve", reason: "" } });
  assert.equal(state.requests.find((r) => r.id === toApprove).status, "Approved");
  dom.window.close();
});
