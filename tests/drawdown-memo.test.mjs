import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { lasDrawdownRecords } from "./helpers/sample-drawdowns.mjs";
import { drawdownDetails, drawdownMemoFileName, drawdownMemoOf, drawdownMemoPdf, drawdownOfRequest } from "../src/pages/loans/drawdownMemo.js";

/*
 * The Drawdown Memo (human, 2026-10-15), in the Sanction Memo's layout, for the maker and
 * the checker: pending approval it names the Drawdown Request No.; approved, SAP's
 * Drawdown No (the TRM deal).
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
/* The strings a PDF shows, in order (WinAnsi bytes as Latin-1). */
const shown = (pdf) => [...latin1(pdf).matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\([\\()])/g, "$1"));
/* A drawdown as GET /api/sap/drawdowns gives it, approved: SAP's TRM deal is its Drawdown No. */
const RECORD = {
  id: "9990/10000059",
  srNo: "10000059",
  transactionNo: "70000014",
  status: "Approved",
  companyCode: "9990",
  businessPartner: "0700000607",
  bpName: "Grand Meridian International Capital",
  sanctionNo: "100440",
  productType: "23A",
  amount: 2500000,
  currency: "INR",
  startDate: "2026-04-01",
  endDate: "2027-03-31",
  interestCategory: "Fixed",
  rate: "9.2500",
  frequency: "Quarterly",
  interestCalc: "ACT/365",
  monthEnd: "No",
};

test("the memo's values: customer, drawdown (pending, rejected or SAP's number), sanction, product, terms", () => {
  const m = drawdownMemoOf(RECORD, { productTypeName: "Loan Txn: LAS", today: "2026-10-15" });
  assert.deepEqual(m, {
    date: "2026-10-15",
    customerNo: "700000607",
    customerName: "Grand Meridian International Capital",
    drawdownNo: "70000014",
    requestNo: "10000059",
    status: "Approved",
    sanctionNo: "100440",
    productType: "23A - Loan Txn: LAS",
    amount: 2500000,
    currency: "INR",
    startDate: "2026-04-01",
    endDate: "2027-03-31",
    interestCategory: "Fixed",
    rate: "9.2500",
    frequency: "Quarterly",
    interestCalc: "ACT/365",
    monthEnd: "No",
  });
  assert.equal(drawdownDetails(m), "70000014 - Grand Meridian International Capital");
  const pending = { ...m, drawdownNo: "", status: "Pending" };
  assert.equal(drawdownDetails(pending), "Pending approval (Drawdown Request No. 10000059)");
  assert.equal(drawdownDetails({ ...pending, status: "Rejected" }), "Rejected (Drawdown Request No. 10000059)");
  assert.deepEqual([drawdownMemoFileName(pending), drawdownMemoFileName(m)], ["Drawdown_Memo_Request_10000059.pdf", "Drawdown_Memo_70000014.pdf"]);
  // SAP's codes as their values; no SAP name for the product type: its code alone.
  const coded = drawdownMemoOf({ ...RECORD, interestCategory: "2", frequency: "02", interestCalc: "4", monthEnd: "01" });
  assert.deepEqual([coded.interestCategory, coded.frequency, coded.interestCalc, coded.monthEnd, coded.productType], ["Variable", "Quarterly", "ACT/366", "Yes", "23A"]);
});

test("a drawdown request as the workspace holds it: the same memo values from its application", () => {
  const p = { id: "P1", partner: "0700000607", partnerDesc: "Grand Meridian International Capital", sanctionNo: "100440", currency: "INR" };
  const r = {
    id: "9990/10000059",
    type: "Drawdown",
    proposalId: "P1",
    amount: 2500000,
    terms: { startDate: "2026-04-01", endDate: "2027-03-31", productType: "23A", interestCategory: "Fixed", rate: 9.25, frequency: "Quarterly", interestCalc: "ACT/365", monthEnd: "No" },
    sapSrNo: "10000059",
    status: "Approved",
    sapInstrument: { number: "70000014", companyCode: "9990" },
  };
  const m = drawdownMemoOf(drawdownOfRequest(r, p), { productTypeName: "Loan Txn: LAS", today: "2026-10-15" });
  assert.deepEqual(m, { ...drawdownMemoOf(RECORD, { productTypeName: "Loan Txn: LAS", today: "2026-10-15" }), rate: 9.25 });
  // Pending: no TRM deal yet.
  assert.equal(drawdownDetails(drawdownMemoOf(drawdownOfRequest({ ...r, status: "Pending", sapInstrument: undefined }, p))), "Pending approval (Drawdown Request No. 10000059)");
});

test("the memo PDF: the sanction memo's sections, rows and signatures, on one page", () => {
  const pdf = drawdownMemoPdf(drawdownMemoOf(RECORD, { productTypeName: "Loan Txn: LAS", today: "2026-10-15" }));
  const t = latin1(pdf);
  assert.match(t, /^%PDF-1\.4\n/);
  const xref = Number(t.match(/startxref\n(\d+)\n/)[1]);
  [...t.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].forEach((m, i) => assert.equal(t.slice(Number(m[1]), Number(m[1]) + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.equal((t.match(/\/Type \/Page /g) || []).length, 1);
  const s = shown(pdf);
  for (const v of [
    "Template",
    "Grand Meridian International Capital",
    "Drawdown Memo",
    "15-10-2026",
    "1. Drawdown Overview",
    "Customer Details",
    "700000607 - Grand Meridian International Capital",
    "Drawdown Details",
    "70000014 - Grand Meridian International Capital",
    "Sanction Details",
    "100440 - Grand Meridian International Capital",
    "Product Type",
    "23A - Loan Txn: LAS",
    "2. Financial Terms",
    "Drawdown Amount",
    "25,00,000.00",
    "Currency",
    "INR",
    "Drawdown Start Date",
    "01-04-2026",
    "Drawdown End Date",
    "31-03-2027",
    "Interest Category",
    "Fixed",
    "Interest Rate",
    "9.25%",
    "Interest Frequency",
    "Quarterly",
    "Interest Calculation Method",
    "ACT/365",
    "Month End",
    "No",
    "3. Recommendations",
    "4. Terms and Conditions",
    "Prepared By",
    "Reviewed By",
    "Approved By",
  ])
    assert.ok(s.includes(v), v);
  assert.equal(s.filter((v) => v === "Name of Authority").length, 3);
  assert.ok(s.some((v) => v.startsWith("The drawdown request has been reviewed")));
  assert.ok(s.some((v) => v.startsWith("1. This drawdown is made under the approved sanction")));
  // The signatures stay on the page: "Approved By" above its foot.
  const signed = [...t.matchAll(/ ([\d.]+) Td \(Approved By\) Tj/g)].map((m) => Number(m[1]));
  assert.ok(signed.length === 1 && signed[0] > 20, `Approved By at ${signed[0]}`);
  // Pending: no Drawdown No; no rate is "-".
  const pending = shown(drawdownMemoPdf(drawdownMemoOf({ ...RECORD, transactionNo: "", status: "Pending", rate: null }, { today: "2026-10-15" })));
  assert.ok(pending.includes("Pending approval (Drawdown Request No. 10000059)"));
  assert.ok(pending.includes("-"));
  assert.ok(!pending.some((v) => v.includes("70000014")));
});

/* The app for a maker or a checker, with SAP's drawdowns: one pending (raised in LAS), one approved. */
async function openApp(user) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const files = [];
  const saved = [];
  dom.window.URL.createObjectURL = (blob) => (files.push(blob), `blob:memo-${files.length}`);
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = function () {
    saved.push([this.getAttribute("href"), this.getAttribute("download")]);
  };
  const state = seed();
  const p = state.proposals.find((x) => x.id === "P2026-002");
  const terms = { startDate: p.startDate, endDate: p.endDate, interestCategory: "1", rate: 9.25, frequency: "01", interestCalc: "4", monthEnd: "01", repaymentType: "02" };
  const requestId = command(state, { username: "maker", role: "maker" }, "drawdownRequest", { proposalId: p.id, amount: 25000, productType: "23A", ...terms }).id;
  const [simulated] = lasDrawdownRecords(state, { utilisation: () => 0, available: () => 0 });
  const sapRow = (srNo, over) => ({ ...simulated, id: `9990/${srNo}`, source: "sap", srNo, companyCode: "9990", sanctionNo: "100440", businessPartner: "0700000461", bpName: "UTI Mutual Fund House", ...over });
  const records = [
    sapRow("00000042", { requestId, status: "Pending", transactionNo: "" }),
    sapRow("00000043", { requestId: "", amount: 75000, status: "Approved", transactionNo: "70000014", maker: "" }),
  ];
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sap/drawdowns") return ok({ source: "sap", records });
    if (url === "/api/sap/drawdown-product-types") return ok({ records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }] });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const dialogs = () => [...doc.querySelectorAll("[role=dialog]")];
  const read = (blob) =>
    new Promise((resolve) => {
      const r = new dom.window.FileReader();
      r.onload = () => resolve(new Uint8Array(r.result));
      r.readAsArrayBuffer(blob);
    });
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  // The drawdown's popup (opened by `open`) → its Drawdown memo → the memo in its viewer.
  async function memoOf(open) {
    await until(() => open(), "drawdown link");
    open().click();
    await until(() => dialogs().length === 1, "drawdown popup");
    const memo = button(dialogs()[0], "Drawdown memo");
    assert.ok(memo, "Drawdown memo on the popup");
    memo.click();
    await until(() => dialogs().length === 2 && dialogs()[1].querySelector("iframe.memo-frame"), "memo viewer");
    return { popup: dialogs()[0], viewer: dialogs()[1], pdf: shown(await read(files.at(-1))) };
  }
  async function close(viewer) {
    button(viewer, "Close").click();
    await until(() => dialogs().length === 1, "viewer closed");
    dialogs()[0].querySelector('[aria-label="Close dialog"]').click();
    await until(() => dialogs().length === 0, "popup closed");
  }
  return { dom, doc, saved, until, memoOf, close, requestId, button };
}

test("maker: the Drawdown memo on each drawdown of the List of Drawdowns, shown and downloadable", async () => {
  const a = await openApp({ username: "maker", role: "maker" });
  await a.until(() => [...a.doc.querySelectorAll(".tabs button")].some((b) => b.textContent === "List of Drawdowns"), "tabs");
  [...a.doc.querySelectorAll(".tabs button")].find((b) => b.textContent === "List of Drawdowns").click();
  // Every status: the drawdowns below are approved, pending and rejected.
  [...a.doc.querySelectorAll(".tabs.sub button")].find((b) => b.textContent.startsWith("All")).click();
  const link = (no) => () => a.doc.querySelector(`button.table-link[aria-label="Open drawdown ${no}"]`);

  // Approved: SAP's Drawdown No on the memo, in a view-only popup (no decision, the memo still there).
  let { popup, viewer, pdf } = await a.memoOf(link("70000014"));
  assert.ok(!a.button(popup, "Approve") && !a.button(popup, "Reject"));
  assert.equal(viewer.querySelector(".modal-head h2").textContent, "Drawdown Memo");
  assert.match(viewer.textContent, /Drawdown No 70000014/);
  assert.equal(viewer.querySelector("iframe").getAttribute("src"), "blob:memo-1");
  assert.ok(pdf.includes("70000014 - UTI Mutual Fund House"));
  assert.ok(pdf.includes("700000461 - UTI Mutual Fund House"));
  assert.ok(pdf.includes("23A - Loan Txn: LAS"));
  assert.ok(pdf.includes("75,000.00"));
  assert.ok(pdf.includes("Monthly") && pdf.includes("ACT/366") && pdf.includes("Yes") && pdf.includes("9.25%"));
  a.button(viewer, "Download").click();
  assert.deepEqual(a.saved, [["blob:memo-1", "Drawdown_Memo_70000014.pdf"]]);
  await a.close(viewer);

  // Pending: no Drawdown No yet, the Drawdown Request No. instead.
  ({ viewer, pdf } = await a.memoOf(link("00000042")));
  assert.match(viewer.textContent, /Pending approval: SAP gives the Drawdown No when the checker approves/);
  assert.ok(pdf.includes("Pending approval (Drawdown Request No. 00000042)"));
  assert.ok(pdf.includes("25,000.00"));
  a.button(viewer, "Download").click();
  assert.deepEqual(a.saved.at(-1), ["blob:memo-2", "Drawdown_Memo_Request_00000042.pdf"]);
  await a.close(viewer);
  a.dom.window.close();
});

test("checker: the Drawdown memo beside Reject and Approve in the Approval Queue", async () => {
  const c = await openApp({ username: "checker", role: "checker" });
  await c.until(() => [...c.doc.querySelectorAll("button")].some((b) => /^Approval queue/.test(b.textContent)), "queue tab");
  [...c.doc.querySelectorAll("button")].find((b) => /^Approval queue/.test(b.textContent)).click();
  const { popup, viewer, pdf } = await c.memoOf(() => c.doc.querySelector(`button[aria-label="Open ${c.requestId}"]`));
  // The popup's own footer (the viewer is a dialog of its own, opened from it).
  assert.deepEqual(
    [...popup.querySelectorAll(".modal-foot button")].filter((b) => b.closest("[role=dialog]") === popup).map((b) => b.textContent.trim()),
    ["Close", "Drawdown memo", "Reject", "Pushback", "Approve"],
  );
  assert.ok(pdf.includes("Pending approval (Drawdown Request No. 00000042)"));
  assert.ok(pdf.includes("100440 - UTI Mutual Fund House"));
  c.button(viewer, "Download").click();
  assert.deepEqual(c.saved, [["blob:memo-1", "Drawdown_Memo_Request_00000042.pdf"]]);
  // Close leaves the drawdown's popup open, its decision still to make.
  c.button(viewer, "Close").click();
  await c.until(() => c.doc.querySelectorAll("[role=dialog]").length === 1, "viewer closed");
  assert.ok(c.button(c.doc.querySelector("[role=dialog]"), "Approve"));
  c.dom.window.close();
});
