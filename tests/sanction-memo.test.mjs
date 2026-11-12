import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { dMonY, dmy, memoFileName, memoOf, sanctionDetails, sanctionMemoPdf } from "../src/modals/details/sanctionMemo.js";

/*
 * The Sanction Memo (human, 2026-10-15), in the layout of Sanction_Memo_100440.pdf, for the
 * maker and the checker: pending approval it names the Request Id; approved, SAP's
 * Sanction No.
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
/* The strings a PDF shows, in order (WinAnsi bytes as Latin-1). */
const shown = (pdf) => [...latin1(pdf).matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\([\\()])/g, "$1"));
/* An application as SAP's T001 gives it. */
const APP = {
  id: "9990/10000059",
  sapSrNo: "10000059",
  companyCode: "9990",
  partner: "0700000607",
  partnerDesc: "Grand Meridian International Capital",
  productId: "LAS03",
  loanType: "LAS",
  sanction: 1000000,
  currency: "INR",
  startDate: "2026-04-01",
  endDate: "2027-03-31",
  penalCharges: null,
  sanctionNo: "",
};

test("the memo's values: customer, sanction (pending or SAP's number), product, terms, dates", () => {
  const m = memoOf(APP, { productName: "Term Loan", productTypeName: "Facility - Loan Against Sec", today: "2026-10-15" });
  assert.deepEqual(m, {
    date: "2026-10-15",
    customerNo: "700000607",
    customerName: "Grand Meridian International Capital",
    sanctionNo: "",
    requestNo: "10000059",
    productCategory: "Term Loan",
    productType: "LAS - Facility - Loan Against Sec",
    limit: 1000000,
    currency: "INR",
    startDate: "2026-04-01",
    endDate: "2027-03-31",
    additionalRate: "",
    collateral: [],
    collateralTotals: { quantity: null, value: null, maxLoan: null },
  });
  assert.equal(sanctionDetails(m), "Pending approval (Request Id 10000059)");
  assert.equal(sanctionDetails({ ...m, sanctionNo: "100440" }), "100440 - Grand Meridian International Capital");
  assert.deepEqual([memoFileName(m), memoFileName({ ...m, sanctionNo: "100440" })], ["Sanction_Memo_Request_10000059.pdf", "Sanction_Memo_100440.pdf"]);
  assert.deepEqual([dmy("2026-10-15"), dMonY("2026-04-01"), dMonY("2027-03-31")], ["15-10-2026", "01-04-2026", "31-03-2027"]);
  // No SAP name for the product type: its code alone.
  assert.equal(memoOf(APP).productType, "LAS");
});

test("the memo's Collateral Details (human, 2026-11-11): each SAP line, its ticker, and the totals", () => {
  const lines = [
    { productType: "23C", name: "Zomato Ltd", isin: "ine758t01015", quantity: 100, unitValue: 250.5, value: 25050, ltvPercent: 50, maxLoanAmount: 12525 },
    { productType: "23B", name: "HDFC Liquid Fund", isin: "INF179K01VQ5", quantity: 10.5, unitValue: 1000, value: 10500, ltvPercent: 80, maxLoanAmount: 8400 },
  ];
  const tickers = new Map([["INE758T01015", { symbol: "ETERNAL", exchange: "NSE" }]]);
  const typeName = (c) => ({ "23C": "Equity", "23B": "Mutual Fund" })[c] || c;
  const m = memoOf({ ...APP, collateralLines: lines }, { today: "2026-11-11", typeName, tickers });
  assert.deepEqual(
    m.collateral.map((c) => [c.type, c.security, c.ticker, c.quantity, c.value, c.ltv, c.maxLoan]),
    [
      ["Equity", "Zomato Ltd", "NSE: ETERNAL", 100, 25050, 50, 12525],
      // No ticker from FSDB: none made up.
      ["Mutual Fund", "HDFC Liquid Fund", "", 10.5, 10500, 80, 8400],
    ],
  );
  assert.deepEqual(m.collateralTotals, { quantity: 110.5, value: 35550, maxLoan: 20925 });
  const s = shown(sanctionMemoPdf(m));
  for (const v of ["3. Collateral Details", "Security", "Ticker", "Equity", "Zomato Ltd", "NSE: ETERNAL", "25,050.00", "50%", "12,525.00", "Total", "2 lines", "35,550.00", "20,925.00"])
    assert.ok(s.includes(v), v);
  // A line missing a figure: no total for it, never an understated one.
  assert.equal(memoOf({ ...APP, collateralLines: [lines[0], { ...lines[1], value: null }] }).collateralTotals.value, null);
});

test("the memo PDF: the sample's sections, rows and wording", () => {
  const approved = memoOf({ ...APP, sanctionNo: "100440", penalCharges: 2 }, { productName: "Term Loan", productTypeName: "Facility - Loan Against Sec", today: "2026-10-15" });
  const pdf = sanctionMemoPdf(approved);
  const t = latin1(pdf);
  assert.match(t, /^%PDF-1\.4\n/);
  const xref = Number(t.match(/startxref\n(\d+)\n/)[1]);
  [...t.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].forEach((m, i) => assert.equal(t.slice(Number(m[1]), Number(m[1]) + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  const s = shown(pdf);
  for (const v of [
    "Template",
    "Grand Meridian International Capital",
    "Sanction Memo",
    "15-10-2026",
    "1. Sanction Overview",
    "Customer Details",
    "700000607 - Grand Meridian International Capital",
    "Sanction Details",
    "100440 - Grand Meridian International Capital",
    "Product Category",
    "Term Loan",
    "Product Type",
    "LAS - Facility - Loan Against Sec",
    "2. Financial Terms",
    "Sanction Limit Amount",
    "10,00,000.00",
    "Currency",
    "INR",
    "Sanction Start Date",
    "01-04-2026",
    "Sanction End Date",
    "31-03-2027",
    "Additional Interest Rate",
    "2%",
    "3. Collateral Details",
    "4. Recommendations",
    "5. Terms and Conditions",
    "Prepared By",
    "Reviewed By",
    "Approved By",
  ])
    assert.ok(s.includes(v), v);
  assert.equal(s.filter((v) => v === "Name of Authority").length, 3);
  assert.ok(s.some((v) => v.startsWith("The sanction request has been reviewed")));
  assert.ok(s.some((v) => v.startsWith("1. Premature withdrawal")));
  // Pending: no Sanction No; "-" for no additional rate; a LAS product name with its "·".
  const pending = shown(sanctionMemoPdf(memoOf(APP, { productName: "Credit Line · Regular", today: "2026-10-15" })));
  assert.ok(pending.includes("Pending approval (Request Id 10000059)"));
  assert.ok(pending.includes("-"));
  assert.ok(pending.includes("Credit Line · Regular"));
});

async function openApp(user, app, sanctions = []) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#proposals",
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
  Object.assign(
    state.proposals.find((x) => x.id === "P2026-005"),
    app,
  );
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sanctions") return ok({ source: "sap", records: sanctions });
    if (url === "/api/sap/product-type?code=LAS") return ok({ source: "sap", code: "LAS", name: "Facility - Loan Against Sec" });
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
  // A row of the list by its linked number → its popup → the memo in its viewer.
  async function memoOfRow(srNo) {
    await until(() => [...doc.querySelectorAll(".table-link")].some((b) => b.querySelector("b")?.textContent === srNo), "list row " + srNo);
    [...doc.querySelectorAll(".table-link")].find((b) => b.querySelector("b")?.textContent === srNo).click();
    await until(() => dialogs().length === 1, "popup");
    const memoButton = [...dialogs()[0].querySelectorAll("button")].find((b) => b.textContent.trim() === "Sanction memo");
    assert.ok(memoButton, "Sanction memo on the popup");
    memoButton.click();
    await until(() => dialogs().length === 2 && dialogs()[1].querySelector("iframe.memo-frame"), "memo viewer");
    return { viewer: dialogs()[1], pdf: shown(await read(files.at(-1))) };
  }
  const tab = (label) => [...doc.querySelectorAll(".tabs button, [role=tab]")].find((b) => b.textContent.trim() === label);
  return { dom, doc, saved, until, dialogs, memoOfRow, tab };
}

test("maker and checker: the Sanction memo on the application and on the sanction, shown and downloadable; the Sanction No once approved", async () => {
  // An application pending approval: no Sanction No yet, the Request Id instead.
  const pending = { sapSrNo: "10000059", companyCode: "9990", partner: "0700000607", partnerDesc: "Grand Meridian International Capital", loanType: "LAS", sanctionNo: "", sanction: 1000000, startDate: "2026-04-01", endDate: "2027-03-31" };
  /* The maker's Pending lists every pending application; the checker's only those TPI has pledged
     (human, 2026-11-03), so the checker's memo is checked on the sanction below. */
  for (const user of [{ username: "maker", role: "maker" }]) {
    const a = await openApp(user, pending);
    // The page opens on All, SAP's sanction records (human, 2026-11-09); a pending application is on Pending.
    const pendingTab = () => [...a.doc.querySelectorAll(".tabs button, [role=tab]")].find((b) => b.textContent.trim().startsWith("Pending"));
    await a.until(pendingTab, "Pending tab");
    pendingTab().click();
    const { viewer, pdf } = await a.memoOfRow("10000059");
    assert.equal(viewer.querySelector(".modal-head h2").textContent, "Sanction Memo");
    assert.match(viewer.textContent, /Pending approval: SAP gives the Sanction No when the checker approves/);
    assert.equal(viewer.querySelector("iframe").getAttribute("src"), "blob:memo-1");
    assert.ok(pdf.includes("Pending approval (Request Id 10000059)"), user.role);
    assert.ok(pdf.includes("LAS - Facility - Loan Against Sec"));
    assert.ok(pdf.includes("10,00,000.00"));
    [...viewer.querySelectorAll("button")].find((b) => b.textContent.trim() === "Download").click();
    assert.deepEqual(a.saved, [["blob:memo-1", "Sanction_Memo_Request_10000059.pdf"]]);
    a.dom.window.close();
  }

  // An approved sanction (the Sanctions tab, SAP's record): SAP's Sanction No on the memo.
  const record = {
    id: "9990/10000060",
    CompanyCode: "9990",
    SrNo: "10000060",
    SanctionNumber: "100440",
    ApplicationId: "",
    BusinessPartner: "700000607",
    BusinessPartnerDescription: "Grand Meridian International Capital",
    LoanType: "LAS",
    StartDate: "2026-04-01",
    EndDate: "2027-03-31",
    LimitAmount: 1000000,
    Currency: "INR",
    PenalCharges: null,
    Status: "02",
    CreatedOn: "2026-10-15",
    CollateralLines: [],
  };
  for (const user of [{ username: "checker", role: "checker" }, { username: "maker", role: "maker" }]) {
    const c = await openApp(user, pending, [record]);
    // The sanction stage's Approved tab (its status tabs, human 2026-10-27).
    await c.until(() => c.tab("Approved (1)"), "Approved tab");
    c.tab("Approved (1)").click();
    // The Sanctions list links the Request Id (SrNo); the Facility No is SAP's own link beside it.
    const { viewer, pdf } = await c.memoOfRow("10000060");
    assert.match(viewer.textContent, /Sanction No 100440/);
    assert.ok(pdf.includes("100440 - Grand Meridian International Capital"), user.role);
    assert.ok(pdf.includes("Term Loan")); // a legacy LAS sanction is a Term Loan (human, 2026-11-12)
    [...viewer.querySelectorAll("button")].find((b) => b.textContent.trim() === "Download").click();
    assert.deepEqual(c.saved, [["blob:memo-1", "Sanction_Memo_100440.pdf"]]);
    // Close leaves the sanction's popup open.
    [...viewer.querySelectorAll("button")].find((b) => b.textContent.trim() === "Close").click();
    await c.until(() => c.dialogs().length === 1, "viewer closed");
    c.dom.window.close();
  }
});

test("the app's Content-Security-Policy lets it frame the PDF it made (blob:), and nothing from another site", async (t) => {
  const { existsSync } = await import("node:fs");
  const { distDir } = await import("../server/config.mjs");
  const { serveFrontend } = await import("../server/http/static.mjs");
  if (!existsSync(`${distDir}/index.html`)) return t.skip("no built frontend (npm run build)");
  let headers = {};
  serveFrontend({ method: "GET" }, { writeHead: (_, h) => (headers = h), end: () => {} }, "/");
  const csp = headers["Content-Security-Policy"];
  // "This content is blocked" in the Sanction Memo viewer was frames falling back to default-src 'self'.
  assert.match(csp, /(^|; )frame-src 'self' blob:(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /frame-src[^;]*(\*|https?:)/);
});
