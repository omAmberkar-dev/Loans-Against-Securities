import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { liveValuation, liveValuationCached } from "../server/integrations/collateral-monitor.mjs";

/*
 * Limit Monitoring's live valuation (human, 2026-11-04; integrations/collateral-monitor.mjs
 * liveValuation): every monitored loan valued now through the run's own reads and valueLoan, read
 * only (no email, nothing written, no lock), with fakes for SAP, TPI and FSDB. Previous: the latest
 * stored run's eligible value, else SAP's value at sanction; updated: TPI's pledged lines at FSDB's
 * price, else the sanction's own lines.
 */
const dir = mkdtempSync(join(tmpdir(), "las-live-"));
const loan = (srNo, lines, over = {}) => ({
  key: `1000/${srNo}`,
  companyCode: "1000",
  srNo,
  sanctionNo: `1005${srNo}`,
  customerNo: "700001",
  customerName: `Customer ${srNo}`,
  outstanding: 1000,
  outstandingPrincipal: 1000,
  // A drawdown created in SAP: Limit Monitoring shows only such sanctions (human, 2026-11-15).
  drawdowns: [{ srNo: `2${srNo}`, deal: `7000000${srNo}`, status: "Approved" }],
  proposal: { id: `P-${srNo}`, approvedOn: "2026-10-01", collateralLines: lines },
  ...over,
});
// As the workspace reads a T003 line: its value (quantity × CollateralValue) and MaxLoanAmount too.
const line = (securityClass, isin, quantity, unitValue, ltvPercent = 50) => ({ securityClass, isin, quantity, unitValue, ltvPercent, value: quantity * unitValue, maxLoanAmount: (quantity * unitValue * ltvPercent) / 100 });
const book = (loans) => async () => ({ loans, masterOf: () => null });
const priced = (map) => async (isins) => ({
  rates: isins.filter((i) => map[i] != null).map((isin) => ({ isin, price: map[isin], timeIst: "2026-11-04 15:25:00", valuationDate: "2026-11-04" })),
  unavailable: isins.filter((i) => map[i] == null).map((isin) => ({ isin, error: `Valuation unavailable for ${isin}.` })),
});
const noTpi = async () => ({ records: [], truncated: false });
const now = () => Date.parse("2026-11-04T10:00:00Z");

test("live valuation: TPI holds no pledge → the sanction's lines at FSDB's price; no run → the value at sanction; nothing written", async () => {
  const file = join(dir, "none", "collateral-monitoring.json");
  const v = await liveValuation({
    file,
    now,
    readBook: book([loan("1", [line("C1", "INE1", 10, 100)]), loan("2", [line("C2", "INE2", 5, 200)])]),
    readPledging: noTpi,
    prices: priced({ INE1: 90 }),
  });
  assert.equal(v.date, "2026-11-04");
  assert.deepEqual(v.errors, []);
  const [one, two] = v.loans;
  assert.deepEqual(one.previous, { value: 500, basis: "sanction", date: "2026-10-01", runId: "" });
  assert.deepEqual(
    { value: one.updated.value, basis: one.updated.basis, valuedAt: one.updated.valuedAt, failure: one.updated.failure },
    { value: 450, basis: "sanction", valuedAt: "2026-11-04 15:25:00", failure: "" },
  );
  // Each line with its price now (FSDB) and at creation (the sanction line), human 2026-11-04.
  assert.deepEqual(one.lines, [{ security: "C1", name: "C1", isin: "INE1", quantity: 10, ltvPercent: 50, price: 90, priceTimeIst: "2026-11-04 15:25:00", creationPrice: 100, creationQuantity: 10, creationLtv: 50, creationTotal: 1000, creationMaxLoan: 500 }]);
  assert.equal(two.updated.value, null);
  assert.match(two.updated.failure, /Valuation unavailable for INE2/);
  assert.equal(existsSync(file), false, "no store written");
});

test("live valuation: the latest completed stored run gives the previous value; TPI unreadable is said once, never a fall", async () => {
  const file = join(dir, "collateral-monitoring.json");
  writeFileSync(
    file,
    JSON.stringify({
      events: [],
      audit: [],
      runs: [
        { runId: "CSR-20261104-RUN", dateKey: "2026-11-04", status: "Running", results: [{ loanKey: "1000/1", eligibleValue: 1 }] },
        { runId: "CSR-20261103-AAA", dateKey: "2026-11-03", status: "Completed", results: [{ loanKey: "1000/1", eligibleValue: 480 }] },
      ],
    }),
  );
  const before = JSON.stringify(JSON.parse(await (await import("node:fs/promises")).readFile(file, "utf8")));
  const v = await liveValuation({
    file,
    now,
    readBook: book([loan("1", [line("C1", "INE1", 10, 100)])]),
    readPledging: async () => {
      throw new Error("TPI down");
    },
    prices: priced({ INE1: 90 }),
  });
  assert.deepEqual(v.loans[0].previous, { value: 480, basis: "run", date: "2026-11-03", runId: "CSR-20261103-AAA" });
  assert.equal(v.loans[0].updated.value, 450, "valued on the sanction's lines");
  assert.deepEqual(v.errors, ["TPI: TPI down"]);
  const after = JSON.stringify(JSON.parse(await (await import("node:fs/promises")).readFile(file, "utf8")));
  assert.equal(after, before, "the store is unchanged");
});

test("live valuation: SAP unreadable throws; the cached read is shared for a minute, fresh reads again", async () => {
  await assert.rejects(() => liveValuation({ file: join(dir, "x.json"), now, readBook: async () => Promise.reject(new Error("VPN down")) }), /VPN down/);
  let reads = 0;
  let t = now();
  const deps = {
    file: join(dir, "y.json"),
    now: () => t,
    readBook: async () => {
      reads++;
      return { loans: [], masterOf: () => null };
    },
    readPledging: noTpi,
    prices: priced({}),
  };
  await liveValuationCached({ fresh: true }, deps);
  await liveValuationCached({}, deps);
  assert.equal(reads, 1, "within a minute: the same answer");
  t += 61 * 1000;
  await liveValuationCached({}, deps);
  assert.equal(reads, 2, "after a minute: read again");
  await liveValuationCached({ fresh: true }, deps);
  assert.equal(reads, 3, "fresh: read again now");
});

test("the report as of an earlier day: the loans of that day, FSDB's prices of that day, the last run on or before it", async () => {
  const file = join(dir, "dated", "collateral-monitoring.json");
  (await import("node:fs")).mkdirSync(join(dir, "dated"), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      events: [],
      audit: [],
      runs: [
        { runId: "CSR-20261103-BBB", dateKey: "2026-11-03", status: "Completed", results: [{ loanKey: "1000/1", eligibleValue: 470 }] },
        { runId: "CSR-20261101-AAA", dateKey: "2026-11-01", status: "Completed", results: [{ loanKey: "1000/1", eligibleValue: 460 }] },
      ],
    }),
  );
  const asked = [];
  let bookDay = "";
  const v = await liveValuation({
    file,
    now,
    date: "2026-11-02",
    readBook: async ({ date }) => ((bookDay = date), { loans: [loan("1", [line("C1", "INE1", 10, 100)])], masterOf: () => null }),
    readPledging: noTpi,
    prices: async (isins, options) => (asked.push(options.asOf), priced({ INE1: 80 })(isins)),
  });
  assert.equal(v.date, "2026-11-02");
  assert.equal(bookDay, "2026-11-02", "the loans as of that day");
  assert.deepEqual(asked, ["2026-11-02"], "FSDB's prices of that day");
  assert.deepEqual(v.loans[0].previous, { value: 460, basis: "run", date: "2026-11-01", runId: "CSR-20261101-AAA" }, "not the later run");
  // A day after today is today.
  const later = await liveValuation({ file, now, date: "2026-12-31", readBook: book([]), readPledging: noTpi, prices: priced({}) });
  assert.equal(later.date, "2026-11-04");
});

test("live valuation: a sanction with no drawdown created is not in the report (human, 2026-11-15)", async () => {
  const v = await liveValuation({
    file: join(dir, "nodraw", "collateral-monitoring.json"),
    now,
    readBook: book([loan("1", [line("C1", "INE1", 10, 100)]), loan("2", [line("C2", "INE2", 5, 200)], { drawdowns: [] })]),
    readPledging: noTpi,
    prices: priced({ INE1: 90, INE2: 180 }),
  });
  assert.deepEqual(v.loans.map((l) => l.srNo), ["1"]);
});
