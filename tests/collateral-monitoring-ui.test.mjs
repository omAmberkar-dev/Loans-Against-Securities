import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * The Collateral shortfall monitoring screen (human, 2026-11-03; src/pages/CollateralShortfallPage.jsx),
 * in the place of the Margin & risk monitor (#risk): the events table with its columns and status
 * filters, the last run and emails-disabled banners, the exposure note, the event's preview
 * grouped as asked, and Run now for the checker only. The API is a stub.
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

const event = (id, status, extra = {}) => ({
  id,
  loanKey: "1000/42",
  companyCode: "1000",
  srNo: "42",
  customerNo: "100440",
  customerName: "Osprey Security Solutions",
  sanctionNo: "100442",
  drawdowns: [{ srNo: "7001", deal: "70000001", status: "Approved" }],
  outstanding: 505000,
  outstandingPrincipal: 500000,
  currentValue: 1040000,
  eligibleValue: 496000,
  shortfall: 9000,
  valuationDate: "2026-11-03",
  monitoringDate: "2026-11-03",
  openedOn: "2026-11-03",
  status,
  pledgingStatus: "Pledged",
  failure: "",
  initialNotifiedAt: "",
  lastNotifiedAt: "",
  resolvedAt: "",
  recipient: { email: "f***@osprey.example.test", source: "SAP business partner (default email)" },
  emailIssue: "",
  lines: [
    { security: "400007", name: "HDFC BANK LTD", isin: "INE040A01034", quantity: 1000, price: 800, priceTimeIst: "2026-11-03 15:25:00", value: 800000, ltvPercent: 50, ltvSource: "Sanction line", eligible: 400000 },
    { security: "400008", name: "RELIANCE INDUSTRIES LTD", isin: "INE002A01018", quantity: 200, price: 1200, priceTimeIst: "2026-11-03 15:25:00", value: 240000, ltvPercent: 40, ltvSource: "Collateral master", eligible: 96000 },
  ],
  notifications: [
    { id: "n1", type: "Initial", recipient: "f***@osprey.example.test", attemptAt: "2026-11-03T13:30:00Z", status: "Not sent", reason: "customer emails are disabled (COLLATERAL_MONITOR_EMAILS)", error: "", messageId: "" },
  ],
  history: [{ runId: "CSR-1", date: "2026-11-03", complete: true, outstanding: 505000, eligibleValue: 496000, shortfall: 9000, change: null, valuationDate: "2026-11-03" }],
  ...extra,
});
const VIEW = (canRun) => ({
  config: { emailsEnabled: false, schedulerEnabled: true, runTimeIst: "18:30", reminderDays: 3, escalation: {}, gaps: ["the company name (email.companyName)"], transportReady: true },
  running: null,
  canRun,
  exposureNote: 'Exposure is LAS\'s existing "outstanding": open principal plus interest and fees due on or before the monitoring date (SAP T008 dues). This basis needs business confirmation.',
  runs: [{ runId: "CSR-20261103-ABC", dateKey: "2026-11-03", trigger: "scheduler", by: "system", startedAt: "2026-11-03T13:00:00Z", finishedAt: "2026-11-03T13:01:00Z", status: "Completed with failures", counts: { loans: 2, shortfall: 1, sufficient: 0, resolved: 0, failed: 1 }, errors: [] }],
  events: [
    event("CSF-1000-42-20261103", "Pending"),
    event("CSF-1000-43-20261103", "Monitoring Failed", { srNo: "43", sanctionNo: "100443", customerName: "Kestrel Traders", shortfall: null, eligibleValue: null, failure: "TPI holds no pledging record for Request Id 43, so there is no pledged collateral to value.", lines: [], notifications: [] }),
  ],
});

async function openApp(role) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#risk",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const posts = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(snapshot(seed()));
    if (url === "/api/collateral-monitoring") return ok(VIEW(role === "checker"));
    if (url === "/api/collateral-monitoring/run" && init?.method === "POST") {
      posts.push(url);
      return ok({ ok: true, run: { ...VIEW(true).runs[0], runId: "CSR-20261103-NEW", trigger: "manual", by: role } });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what = "") => {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  };
  return { dom, doc, until, posts };
}

test("the checker's screen: columns, filters, banners, the grouped preview and Run now", async () => {
  const { dom, doc, until, posts } = await openApp("checker");
  await until(() => doc.querySelector("table"), "the events table");
  assert.match(doc.querySelector(".sidebar nav button.active").textContent, /Collateral shortfall monitoring/);
  assert.ok(![...doc.querySelectorAll(".sidebar nav button")].some((b) => /Margin & risk/.test(b.textContent)), "one margin screen");
  const heads = [...doc.querySelectorAll("table thead th")].map((th) => th.textContent.trim());
  for (const h of ["Customer No", "Customer Name", "Sanction No", "Outstanding Loan Amount (₹)", "Eligible Collateral Value (₹)", "Collateral Shortfall (₹)", "Valuation Date", "Initial / Last Notification Date", "Status"])
    assert.ok(heads.some((x) => x.startsWith(h)), `column ${h} in ${heads.join(" | ")}`);
  const body = doc.body.textContent;
  for (const s of ["Pending", "Notified", "Resolved", "Monitoring Failed"]) assert.ok(body.includes(s), `filter ${s}`);
  assert.match(body, /Customer emails are disabled \(COLLATERAL_MONITOR_EMAILS is not "on"\)/);
  assert.match(body, /the company name \(email\.companyName\) is not set/);
  assert.match(body, /Last run CSR-20261103-ABC for 03-11-2026 \(scheduler\)/);
  assert.match(body, /needs business confirmation/);
  assert.match(body, /5,05,000\.00/);
  assert.match(body, /03-11-2026/);
  // The preview, grouped.
  [...doc.querySelectorAll("table tbody tr")].find((tr) => tr.textContent.includes("Osprey")).querySelector("button").click();
  await until(() => doc.querySelector("[role=dialog]"), "the preview");
  const dialog = doc.querySelector("[role=dialog]");
  const sections = [...dialog.querySelectorAll(".detail-section h3")].map((h) => h.textContent);
  assert.deepEqual(sections, ["Customer", "Loan", "Collateral lines (Pledged in TPI)", "Shortfall", "Notification history", "Daily history"]);
  for (const s of ["HDFC BANK LTD (400007)", "INE040A01034", "03-11-2026 15:25", "50% · Sanction line", "40% · Collateral master", "4,96,000.00", "9,000.00", "Not sent", "customer emails are disabled", "70000001"])
    assert.ok(dialog.textContent.includes(s), `preview shows ${s}`);
  [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Close").click();
  await until(() => !doc.querySelector("[role=dialog]"));
  // Run now.
  const runNow = [...doc.querySelectorAll("button")].find((b) => b.textContent.includes("Run now"));
  assert.ok(runNow, "the checker runs it");
  runNow.click();
  await until(() => posts.length === 1 && doc.body.textContent.includes("CSR-20261103-NEW"), "the run's outcome");
  dom.window.close();
});

test("the maker's screen: no Run now", async () => {
  const { dom, doc, until } = await openApp("maker");
  await until(() => doc.querySelector("table"), "the events table");
  assert.ok(![...doc.querySelectorAll("button")].some((b) => b.textContent.includes("Run now")));
  assert.match(doc.body.textContent, /Osprey Security Solutions/);
  dom.window.close();
});
