import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { lasDrawdownRecords } from "./helpers/sample-drawdowns.mjs";

/*
 * The maker's List of Drawdowns (Loan & Drawdowns), in an in-memory DOM: its rows are
 * GET /api/sap/drawdowns records, numbered as SAP numbers them (leading zeros kept), never
 * the placeholder numbers the browser used to make up; each Drawdown Request ID is a link that
 * opens that drawdown's own detail, read-only for the maker; a Drawdown No opens SAP's display
 * of its deal (SAP Reporting's transaction pop-up); a facility's Facility No opens its LAS
 * application. Not a visual check.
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

test("the browser makes up no drawdown numbers: the mock register is gone", () => {
  assert.ok(!existsSync("src/pages/loans/loanMock.js"));
  const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  for (const f of files("src").filter((f) => /\.(js|jsx)$/.test(f))) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /dummyDrawdowns|nextDrawdownTxnNo|DD0000001/, f);
  }
});

test("maker's List of Drawdowns: SAP's numbers, each a link to its own drawdown", async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  // The app refreshes from SAP every 10 s (App.jsx); a window left open keeps the run alive.
  t.after(() => dom.window.close());
  const state = seed();
  const maker = { username: "maker", role: "maker" };
  const p = state.proposals.find((x) => x.id === "P2026-002");
  const terms = { startDate: p.startDate, endDate: p.endDate, interestCategory: "1", rate: 9.25, frequency: "01", interestCalc: "4", monthEnd: "01", repaymentType: "02" };
  const requestId = command(state, maker, "drawdownRequest", { proposalId: p.id, amount: 10000, productType: "23A", ...terms }).id;
  const figures = { utilisation: () => 0, available: () => 0 };
  // In simulation the LAS request, with no SAP number; then two rows as SAP's list gives them.
  const [simulated] = lasDrawdownRecords(state, figures);
  const sapRow = (srNo, over) => ({ ...simulated, id: `1000/${srNo}`, source: "sap", srNo, companyCode: "1000", ...over });
  const records = [
    simulated,
    sapRow("00000042", { requestId, amount: 25000, status: "Pending", transactionNo: "" }),
    sapRow("00000043", { requestId: "", amount: 75000, status: "Approved", transactionNo: "1000000123", maker: "" }),
  ];
  const sanction = {
    id: "1000/10000024",
    Status: "02",
    ApplicationId: p.id,
    CompanyCode: "1000",
    SanctionNumber: "100449",
    BusinessPartner: "700000461",
    BusinessPartnerDescription: "UTI Mutual Fund House",
    SanctionName: "UTI LAS credit line",
    StartDate: p.startDate,
    EndDate: p.endDate,
    LimitAmount: p.sanction,
    Currency: "INR",
    UtilizedAmount: 0,
  };
  let drawdownCalls = 0;
  // The deal as SAP Reporting's service gives it (ZFS_SB_TRMPOSVAL26E Transaction with _Flow).
  const DEAL = {
    CompanyCode: "1000",
    CompanyCodeName: "Fourth Signal Finance Ltd",
    FinancialTransaction: "0001000000123",
    FinancialInstrProductCategory: "550",
    FinancialInstrumentProductType: "23A",
    ProductTypeName: "Loan Txn: LAS",
    FinancialInstrTransactionType: "100",
    TransactionTypeName: "Investment",
    ActiveActivity: "1",
    ActivityCategoryName: "Contract",
    Counterparty: "0700000461",
    CounterpartyName: "UTI Mutual Fund House",
    TermStartDate: "2026-04-01",
    TermEndDate: "2027-03-31",
    _Flow: [
      { FinancialInstrumentActivity: "1", FinTransFlowNumber: "1", FinTransFlowCategory: "10", FinTransFlowType: "1100", FinTransFlowTypeName: "Loan Given: Disbursement",
        FinTransFlowPaytAmt: 75000, FinTransFlowPaytAmtCrcy: "INR", FinTransFlowPaytAmtDirection: "-", FinTransFlowPaymentDate: "2026-04-01" },
    ],
  };
  const dealCalls = [];
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user: maker });
    if (url === "/api/state") return ok(snapshot(state));
    // The second: a facility in SAP's list that this LAS holds no application for.
    if (url === "/api/sanctions")
      return ok({
        records: [
          sanction,
          { ...sanction, id: "1000/00000077", ApplicationId: "", SanctionNumber: "70000004", LimitAmount: 500000 },
          // Approved but with no facility number: its serial number must not stand in for one.
          { ...sanction, id: "1000/10000099", SrNo: "10000099", ApplicationId: "", SanctionNumber: "", TransactionNumber: "1000000999" },
        ],
      });
    if (url === "/api/sap/drawdowns") {
      drawdownCalls++;
      return ok({ source: "sap", records });
    }
    // The company names the screens show next to a company code.
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "1000", name: "Fourth Signal Finance Ltd" }] });
    if (url === "/api/sap/drawdown-product-types") return ok({ records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }] });
    if (url.startsWith("/api/sap/trm-deal?")) {
      dealCalls.push(Object.fromEntries(new URL(url, "http://localhost").searchParams));
      return ok({ source: "position", deal: DEAL });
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
  const closeDialog = async () => {
    dialog().querySelector('[aria-label="Close dialog"]').click();
    await until(() => !dialog(), "dialog closed");
  };

  // The workbench: every facility's Facility No is a link; the BP is plain text.
  await until(() => doc.querySelectorAll(".ld-add").length === 3, "workbench rows");
  // The column is the facility number, by name; no other number stands in for a missing one.
  assert.ok([...doc.querySelectorAll(".ld-table th")].some((th) => th.textContent === "Facility No"));
  assert.ok(![...doc.querySelectorAll(".ld-table th")].some((th) => th.textContent === "Txn No"));
  const noFacility = doc.querySelector('button.table-link[aria-label="Open facility 1000/10000099"]');
  assert.equal(noFacility.textContent, "No facility no.");
  assert.doesNotMatch(noFacility.closest("tr").textContent, /10000099|1000000999/);
  const facilityLink = doc.querySelector('button.table-link[aria-label="Open facility 100449"]');
  assert.ok(facilityLink, "the facility number is a link");
  // Descriptions: the company code with its name, the facility with what it is.
  await until(() => /1000 – Fourth Signal Finance Ltd/.test(facilityLink.closest("tr").textContent), "company name");
  // The facility's number alone: no description (sanction name or BP) under it.
  assert.equal(facilityLink.closest("td").textContent, "100449");
  assert.equal(facilityLink.closest("tr").querySelectorAll(".table-link").length, 1, "only the facility number is a link");
  facilityLink.click();
  await until(() => dialog(), "application dialog");
  assert.equal(dialog().getAttribute("aria-label"), p.id);
  // A view only: the footer has Close and no action buttons (the Action column has them),
  // only the Sanction memo, which shows something rather than doing anything.
  const footer = [...dialog().querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim());
  assert.deepEqual(footer, ["Close", "Sanction memo"]);
  await closeDialog();
  // A facility with no LAS application: a link too, its row saying why, its dialog explaining.
  const orphan = doc.querySelector('button.table-link[aria-label="Open facility 70000004"]');
  assert.ok(orphan, "a facility with no LAS application is a link too");
  assert.equal(orphan.closest("td").textContent, "70000004");
  assert.match(orphan.closest("tr").textContent, /No LAS application/);
  assert.doesNotMatch(facilityLink.closest("td").textContent, /No LAS application/);
  orphan.click();
  await until(() => dialog(), "facility dialog");
  assert.equal(dialog().getAttribute("aria-label"), "Facility 70000004");
  assert.match(dialog().textContent, /holds no loan application for it/);
  assert.match(dialog().textContent, /5,00,000/);
  await closeDialog();
  // Its "+ Drawdown" gives the same reason at once, instead of a form that cannot be saved.
  orphan.closest("tr").querySelector(".ld-add").click();
  await until(() => dialog(), "reason on + Drawdown");
  assert.equal(dialog().getAttribute("aria-label"), "Facility 70000004");
  assert.ok(!dialog().querySelector(".combo-trigger"), "no drawdown form");
  await closeDialog();

  // The register, from the API: SAP's numbers exactly as SAP holds them.
  [...doc.querySelectorAll(".tabs button")].find((b) => b.textContent === "List of Drawdowns").click();
  // By status: Pending first; All lists every drawdown.
  await until(() => doc.querySelector(".tabs.sub button.active")?.textContent.startsWith("Pending"), "status tabs");
  [...doc.querySelectorAll(".tabs.sub button")].find((b) => b.textContent.startsWith("All")).click();
  const register = () => [...doc.querySelectorAll("section.panel")].find((x) => x.querySelector("h3")?.textContent === "List of Drawdowns");
  await until(() => register()?.querySelectorAll("tbody tr").length === 3 && /00000043/.test(doc.body.textContent), "register rows");
  assert.ok(drawdownCalls >= 1);
  assert.doesNotMatch(doc.body.textContent, /DD0000001/);
  const heads = [...register().querySelectorAll("thead th")].map((th) => th.textContent);
  assert.ok(heads.includes("Drawdown Request ID") && heads.includes("Drawdown No") && !heads.includes("TRM Deal No"), heads.join());
  // Every Drawdown Request ID is the link to its drawdown; the Drawdown No (the TRM deal SAP
  // makes on approval) is a link to SAP's display of that deal once SAP has given it.
  const row = (requestNo) => [...register().querySelectorAll("tbody tr")].find((tr) => tr.textContent.includes(requestNo));
  const linkOf = (requestNo) => row(requestNo).querySelector('button.table-link[aria-label^="Open drawdown"]');
  const dealLinkOf = (requestNo) => row(requestNo).querySelector('button.table-link[aria-label^="Display SAP transaction"]');
  assert.deepEqual(
    [requestId, "00000042", "00000043"].map((n) => linkOf(n)?.textContent),
    [requestId, "00000042", "00000043"],
  );
  assert.equal(dealLinkOf("00000043").textContent, "1000000123");
  assert.match(row("00000043").textContent, /Approved/);
  // Not approved yet: plain text saying so, and why; no link to a deal SAP has not made.
  assert.equal(dealLinkOf("00000042"), null);
  assert.ok([...row("00000042").cells].some((cell) => cell.textContent === "Not assigned yet"));
  assert.ok([...row("00000042").cells].some((cell) => cell.textContent === "SAP assigns it when the checker approves"));
  assert.match(row(requestId).textContent, /LAS request; no SAP number/);

  // The Drawdown No opens SAP Reporting's transaction pop-up for that deal, in its company code.
  dealLinkOf("00000043").click();
  await until(() => dialog()?.querySelector(".ftr"), "SAP transaction pop-up");
  assert.deepEqual(dealCalls, [{ companyCode: "1000", deal: "1000000123" }]);
  assert.equal(dialog().getAttribute("aria-label"), "Display Interest Rate Instrument: Structure");
  assert.match(dialog().querySelector(".ftr-head").textContent, /Fourth Signal Finance Ltd/);
  assert.match(dialog().querySelector(".ftr-head").textContent, /1000000123/);
  // A LAS loan drawdown has Other Flows (its fees), as 35B does; only 26A and 26M have none.
  assert.deepEqual(
    [...dialog().querySelectorAll(".ftr-tabs button")].map((b) => b.textContent),
    ["Structure", "Administr.", "Other Flows", "Payment Details", "Cash Flow", "Status"],
  );
  [...dialog().querySelectorAll(".ftr-tabs button")].find((b) => b.textContent === "Cash Flow").click();
  await until(() => dialog().querySelector(".ftr-grid tbody td"), "cash flow grid");
  assert.match(dialog().querySelector(".ftr-grid").textContent, /Loan Given: Disbursement/);
  assert.match(dialog().querySelector(".ftr-grid tfoot").textContent, /75,000\.00-/);
  // The pop-up's dates are LAS's DD/MM/YYYY.
  assert.match(dialog().querySelector(".ftr-grid").textContent, /01-04-2026/);
  // From SAP Reporting's own service: no note about texts left out.
  assert.equal(dialog().querySelector(".ftr-source"), null);
  await closeDialog();

  // Each link opens its own drawdown, read-only for the maker.
  linkOf("00000043").click();
  await until(() => dialog(), "drawdown dialog");
  assert.equal(dialog().getAttribute("aria-label"), "Drawdown");
  // Shown without SAP's ALPHA zeros (2026-10-29).
  assert.match(dialog().textContent, /Drawdown Request ID 43 /);
  assert.match(dialog().textContent, /1000000123/);
  assert.match(dialog().textContent, /75,000/);
  assert.ok(!dialog().querySelector("textarea"), "no remarks box for the maker");
  const buttons = [...dialog().querySelectorAll("button")].map((b) => b.textContent.trim());
  assert.ok(!buttons.includes("Approve") && !buttons.includes("Reject"), "no decision for the maker");
  assert.doesNotMatch(dialog().textContent, /Raised outside LAS/);
  // The View Drawdown pop-up has no Principal Repayment Schedule (human, 2026-11-13): two tabs.
  assert.deepEqual([...dialog().querySelectorAll('.dd-approval [role="tab"]')].map((t) => t.textContent), ["Drawdown Details", "Fees & Charges"]);
  assert.doesNotMatch(dialog().textContent, /Principal Repayment Schedule/);
  await closeDialog();

  linkOf("00000042").click();
  await until(() => dialog(), "second drawdown dialog");
  assert.match(dialog().textContent, /Drawdown Request ID 42 /);
  assert.match(dialog().textContent, /25,000/);
  assert.match(dialog().textContent, new RegExp(requestId));
  assert.ok(!dialog().querySelector("textarea"), "a pending drawdown is read-only for the maker too");
  await closeDialog();
});
