import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/db/seed.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { lasDrawdownRecords } from "../server/integrations/sap/drawdown.mjs";

/*
 * The maker's List of Drawdowns (Loan & Drawdowns), in an in-memory DOM: its rows are
 * GET /api/sap/drawdowns records, numbered as SAP numbers them (leading zeros kept), never
 * the placeholder numbers the browser used to make up; each Drawdown No is a link that
 * opens that drawdown's own detail, read-only for the maker; a facility's Facility No opens its
 * LAS application. Not a visual check.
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

test("the browser makes up no drawdown numbers: the mock register is gone", () => {
  assert.ok(!existsSync("src/pages/loans/loanMock.js"));
  const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  for (const f of files("src").filter((f) => /\.(js|jsx)$/.test(f))) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /dummyDrawdowns|nextDrawdownTxnNo|DD0000001/, f);
  }
});

test("maker's List of Drawdowns: SAP's numbers, each a link to its own drawdown", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const state = seed();
  const maker = { username: "maker", role: "maker" };
  const p = state.proposals.find((x) => x.id === "P2026-002");
  const terms = { startDate: p.startDate, endDate: p.endDate, interestCategory: "1", rate: 9.25, frequency: "02", interestCalc: "4", monthEnd: "01" };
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
    StartDate: p.startDate,
    EndDate: p.endDate,
    LimitAmount: p.sanction,
    Currency: "INR",
    UtilizedAmount: 0,
  };
  let drawdownCalls = 0;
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
    if (url === "/api/sap/drawdown-product-types") return ok({ records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }] });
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
  assert.equal(facilityLink.closest("tr").querySelectorAll(".table-link").length, 1, "only the facility number is a link");
  facilityLink.click();
  await until(() => dialog(), "application dialog");
  assert.equal(dialog().getAttribute("aria-label"), p.id);
  // A view only: the footer has Close and no action buttons (the Action column has them).
  const footer = [...dialog().querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim());
  assert.deepEqual(footer, ["Close"]);
  await closeDialog();
  // A facility with no LAS application: a link too, its row saying why, its dialog explaining.
  const orphan = doc.querySelector('button.table-link[aria-label="Open facility 70000004"]');
  assert.ok(orphan, "a facility with no LAS application is a link too");
  assert.match(orphan.closest("td").textContent, /No LAS application/);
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
  const register = () => [...doc.querySelectorAll("section.panel")].find((x) => x.querySelector("h3")?.textContent === "List of Drawdowns");
  await until(() => register()?.querySelectorAll("tbody tr").length === 3 && /00000043/.test(doc.body.textContent), "register rows");
  assert.ok(drawdownCalls >= 1);
  assert.doesNotMatch(doc.body.textContent, /DD0000001/);
  const links = [...register().querySelectorAll("tbody button.table-link")];
  assert.deepEqual(links.map((b) => b.textContent).sort(), ["00000042", "00000043", requestId].sort());
  // The one SAP has not numbered says what its number is.
  const unnumbered = links.find((b) => b.textContent === requestId).closest("td");
  assert.match(unnumbered.textContent, /LAS request; no SAP number/);
  const row = (no) => links.find((b) => b.textContent === no).closest("tr");
  assert.match(row("00000043").textContent, /1000000123/);
  assert.match(row("00000043").textContent, /Approved/);

  // Each link opens its own drawdown, read-only for the maker.
  links.find((b) => b.textContent === "00000043").click();
  await until(() => dialog(), "drawdown dialog");
  assert.equal(dialog().getAttribute("aria-label"), "Drawdown");
  assert.match(dialog().textContent, /Drawdown No 00000043/);
  assert.match(dialog().textContent, /1000000123/);
  assert.match(dialog().textContent, /75,000/);
  assert.ok(!dialog().querySelector("textarea"), "no remarks box for the maker");
  const buttons = [...dialog().querySelectorAll("button")].map((b) => b.textContent.trim());
  assert.ok(!buttons.includes("Approve") && !buttons.includes("Reject"), "no decision for the maker");
  assert.doesNotMatch(dialog().textContent, /Raised outside LAS/);
  await closeDialog();

  links.find((b) => b.textContent === "00000042").click();
  await until(() => dialog(), "second drawdown dialog");
  assert.match(dialog().textContent, /Drawdown No 00000042/);
  assert.match(dialog().textContent, /25,000/);
  assert.match(dialog().textContent, new RegExp(requestId));
  assert.ok(!dialog().querySelector("textarea"), "a pending drawdown is read-only for the maker too");
  await closeDialog();
});
