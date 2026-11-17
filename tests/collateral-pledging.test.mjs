import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applicationFromSap } from "../server/workspace/sap-workspace.mjs";
import { forgetPledging, pledgingListFromTpi, postPledging, readPledging } from "../server/integrations/tpi-pledging.mjs";
import { buildPledgingRequest, checkerRefusal } from "../server/services/pledging.mjs";
import {
  checkPledgedForChecker,
  initiateAfterSave,
  initiatePledging,
  initiationOutcome,
  pledgingPreflight,
  pledgingSnapshot,
} from "../server/controllers/pledging.controller.mjs";
import { isPledged, pledgingOf } from "../src/utils/pledging.js";
import { seed } from "./helpers/sample-workspace.mjs";

/*
 * Collateral pledging in TPI (human, 2026-11-03): TPI's list mapped, an application's status from
 * its lines (01 Initiated, 02 Pledged, nothing else), a duplicate refused before anything is sent,
 * TPI's own error surfaced, and the checker refused until TPI has pledged. TPI is never called:
 * fetch is stubbed, and the config is a file of the test's own.
 */
const URL_ = "https://tpi.test/api/v1/pledging";
const MASTER = { 400007: { securityClass: "400007", productType: "23C", longName: "Bharti Airtel Eq", isin: "INE397D01024", entitySet: "Stock" } };
const ROW = {
  CompanyCode: "9990",
  SrNo: "00000042",
  Status: "01",
  CustomerCode: "0700000461",
  CustomerName: "Osprey Security Solutions",
  RequestedAmount: 50000,
  CollateralValue: 125050,
  LtvPct: 60,
  MaxLoanAmount: 75030,
  StartDate: "2026-10-01",
  EndDate: "2027-09-30",
  SanctionNo: "",
  _Collateral: [{ LineNum: "10000034", Security: "400007", Quantity: 100, CollateralValue: 1250.5, LtvPct: 60, MaxLoanAmount: 75030 }],
};
const app = (row = ROW) => applicationFromSap(row, { securityOf: (k) => MASTER[k] });
const line = (Status, StatusDesc, extra = {}) => ({
  Id: 1,
  CollateralType: "23C",
  Security: "400007",
  ISIN: "INE397D01024",
  DematNumber: "1208160001234567",
  Quantity: 100,
  CollateralValue: 1250.5,
  TotalValue: 125050,
  LTV: 60,
  MaxLoanAmount: 75030,
  Status,
  StatusDesc,
  CreatedAt: "2026-11-03T09:00:00Z",
  UpdatedAt: "2026-11-03T10:00:00Z",
  ...extra,
});
const tpiRecord = (lines, SanctionNo = "42") => ({ CompanyCode: "9990", SanctionNo, CustomerNo: "0700000461", CustomerName: "Osprey Security Solutions", Collateral: lines });
const answer = (records, extra = {}) => ({ found: records.length > 0, record_count: records.length, collateral_count: 1, truncated: false, checked_at: "2026-11-03T10:05:00Z", records, ...extra });
const list = (records, extra) => pledgingListFromTpi(answer(records, extra));

/* A config file of the test's own, and fetch answering from `respond(url, init)`. */
function sandbox(respond) {
  const dir = mkdtempSync(join(tmpdir(), "tpi-pledging-"));
  const file = join(dir, "verification-services.json");
  writeFileSync(file, JSON.stringify({ PLEDGING: URL_ }));
  const before = process.env.VERIFICATION_SERVICES_CONFIG,
    realFetch = globalThis.fetch,
    calls = [];
  process.env.VERIFICATION_SERVICES_CONFIG = file;
  forgetPledging();
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await respond(String(url), init);
    return { status: r.status, json: async () => (r.body === undefined ? Promise.reject(new Error("not JSON")) : r.body) };
  };
  return {
    calls,
    restore() {
      globalThis.fetch = realFetch;
      forgetPledging();
      if (before === undefined) delete process.env.VERIFICATION_SERVICES_CONFIG;
      else process.env.VERIFICATION_SERVICES_CONFIG = before;
    },
  };
}

test("TPI's GET is mapped to LAS's names, truncated passed on, and kept a few seconds", async () => {
  const box = sandbox(() => ({ status: 200, body: answer([tpiRecord([line("02", "Pledged")])], { truncated: true }) }));
  try {
    const l = await readPledging();
    assert.deepEqual(l.records[0], {
      companyCode: "9990",
      sanctionNo: "42",
      customerNo: "0700000461",
      customerName: "Osprey Security Solutions",
      lines: [
        {
          id: 1,
          collateralType: "23C",
          security: "400007",
          isin: "INE397D01024",
          dematNumber: "1208160001234567",
          quantity: 100,
          collateralValue: 1250.5,
          totalValue: 125050,
          ltv: 60,
          maxLoanAmount: 75030,
          status: "02",
          statusDesc: "Pledged",
          createdAt: "2026-11-03T09:00:00Z",
          updatedAt: "2026-11-03T10:00:00Z",
        },
      ],
    });
    assert.deepEqual([l.recordCount, l.truncated, l.checkedAt], [1, true, "2026-11-03T10:05:00Z"]);
    // One GET, no query parameter (TPI refuses them); the next read within the cache is free.
    await readPledging();
    assert.deepEqual(box.calls.map((c) => [c.method, c.url]), [["GET", URL_]]);
    await readPledging({ fresh: true });
    assert.equal(box.calls.length, 2);
  } finally {
    box.restore();
  }
});

test("a GET TPI refuses, cannot answer, or answers in another shape is an error, never an empty list", async () => {
  let box = sandbox(() => ({ status: 400, body: { error: "Unsupported query parameter", fields: {} } }));
  try {
    await assert.rejects(readPledging(), (e) => e.status === 502 && /HTTP 400\): Unsupported query parameter/.test(e.message));
  } finally {
    box.restore();
  }
  box = sandbox(() => {
    throw new Error("ECONNREFUSED");
  });
  try {
    await assert.rejects(readPledging(), (e) => e.status === 503 && /could not be reached/.test(e.message));
  } finally {
    box.restore();
  }
  assert.throws(() => pledgingListFromTpi({ items: [] }), (e) => e.status === 502);
});

test("an application's status follows its lines: any 01 Initiated, every 02 Pledged, anything else not pledged", () => {
  const p = app();
  assert.deepEqual([pledgingOf(p, list([])).code, pledgingOf(p, list([])).label], ["none", "Not initiated"]);
  const initiated = pledgingOf(p, list([tpiRecord([line("02", "Pledged"), line("01", "Initiated", { Id: 2, Security: "400012" })])]));
  assert.deepEqual([initiated.code, initiated.label, initiated.tone], ["initiated", "Initiated", "amber"]);
  const pledged = pledgingOf(p, list([tpiRecord([line("02", "Pledged")])]));
  assert.deepEqual([pledged.code, pledged.label, pledged.tone, pledged.pledgedAt, pledged.submittedAt], ["pledged", "Pledged", "green", "2026-11-03T10:00:00Z", "2026-11-03T09:00:00Z"]);
  // A code nobody has defined reads as TPI's own words and is never pledged.
  const odd = pledgingOf(p, list([tpiRecord([line("09", "On hold")])]));
  assert.deepEqual([odd.code, odd.label, isPledged(p, list([tpiRecord([line("09", "On hold")])]))], ["other", "On hold", false]);
  assert.equal(pledgingOf(p, list([tpiRecord([line("", "")])])).label, "TPI status (blank)");
  // Matched on company code + SrNo without leading zeros, either side.
  assert.equal(pledgingOf(p, list([tpiRecord([line("02", "Pledged")], "0000000042")])).code, "pledged");
  assert.equal(pledgingOf(p, list([tpiRecord([line("02", "Pledged")], "43")])).code, "none");
  assert.equal(pledgingOf(p, list([{ ...tpiRecord([line("02", "Pledged")]), CompanyCode: "1000" }])).code, "none");
  // Pledged, but the application's quantity has since been changed: not pledged.
  const changed = app({ ...ROW, _Collateral: [{ ...ROW._Collateral[0], Quantity: 120 }] });
  assert.equal(pledgingOf(changed, list([tpiRecord([line("02", "Pledged")])])).code, "changed");
  // TPI not readable: nothing is pledged; a truncated list says it may be incomplete.
  assert.equal(pledgingOf(p, { error: "TPI down" }).code, "unavailable");
  assert.equal(pledgingOf(p, list([], { truncated: true })).incomplete, true);
});

test("a legacy pending application (no TPI record) is Not initiated, and the checker cannot decide it", () => {
  const legacy = app({ ...ROW, SrNo: "00000007", CreatedDate: "2026-09-01" });
  const view = pledgingOf(legacy, list([tpiRecord([line("02", "Pledged")])]));
  assert.deepEqual([view.code, view.label], ["none", "Not initiated"]);
  assert.match(checkerRefusal(legacy, list([])), /^Application 7 has not been initiated for collateral pledging in TPI\./);
});

test("the pledging body: buildTpiCollateralRequest's rules, with the SAP SrNo as SanctionNo", () => {
  const { body } = buildPledgingRequest(app(), { dematOf: () => "1208160001234567" });
  assert.deepEqual(body, {
    CompanyCode: "9990",
    SanctionNo: "42",
    CustomerNo: "0700000461",
    CustomerName: "Osprey Security Solutions",
    Collateral: [{ LineNo: "10000034", CollateralType: "23C", Security: "400007", ISIN: "INE397D01024", DematNumber: "1208160001234567", Quantity: 100, CollateralValue: 1250.5, TotalValue: 125050, LTV: 60, MaxLoanAmount: 75030 }],
  });
  // No demat: still a body, its demat number blank (human, 2026-11-04: not needed).
  assert.equal(buildPledgingRequest(app()).body.Collateral[0].DematNumber, "");
  assert.throws(() => buildPledgingRequest({ ...app(), sapSrNo: "" }, { dematOf: () => "X" }), (e) => e.status === 422 && /no SAP request number/.test(e.message));
});

test("initiate: read TPI first, refuse a duplicate (409) before sending, then confirm by reading again", async () => {
  const { body } = buildPledgingRequest(app(), { dematOf: () => "1208160001234567" });
  const posted = [];
  let held = [];
  const deps = {
    read: async () => list(held),
    post: async (b) => (posted.push(b), (held = [tpiRecord([line("01", "Initiated")])]), { status: 201, answer: { id: 9 } }),
  };
  const r = await initiatePledging({ companyCode: "9990", srNo: "00000042", body }, deps);
  assert.deepEqual([r.initiated, r.confirmed, r.status, posted.length], [true, true, 201, 1]);
  assert.deepEqual(posted[0], body);
  assert.deepEqual(initiationOutcome("00000042", r), {
    message: "Collateral pledging initiated in TPI for Request Id 42 (Initiated). The application reaches the Sanction Checker once TPI marks every collateral line Pledged.",
  });
  // A second time: TPI holds it, so nothing is sent.
  await assert.rejects(
    initiatePledging({ companyCode: "9990", srNo: "42", body }, deps),
    (e) => e.status === 409 && /TPI already holds a pledging record for Request Id 42 in company code 9990 \(1 collateral line: Initiated\)\. It was not sent again\./.test(e.message),
  );
  assert.equal(posted.length, 1);
  // Two at once: the second is refused while the first is under way.
  held = [];
  let release;
  const slow = { read: deps.read, post: () => new Promise((r) => (release = () => r({ status: 201, answer: null }))) };
  const first = initiatePledging({ companyCode: "9990", srNo: "77", body }, slow);
  await assert.rejects(initiatePledging({ companyCode: "9990", srNo: "077", body }, slow), (e) => e.status === 409 && /already being initiated/.test(e.message));
  await new Promise((r) => setTimeout(r, 0));
  release();
  const done = await first;
  // Accepted but not seen again: said as a warning, not a plain success.
  assert.equal(done.confirmed, false);
  assert.match(initiationOutcome("77", done).warning, /TPI accepted the pledging request \(HTTP 201\), but its list does not show the record yet/);
});

test("a POST TPI refuses surfaces TPI's error; after the SAP save it is reported, never thrown", async () => {
  const box = sandbox((url, init) =>
    init.method === "POST" ? { status: 400, body: { error: "SanctionNo is required.", fields: { SanctionNo: "required" } } } : { status: 200, body: answer([]) },
  );
  try {
    await assert.rejects(postPledging({ CompanyCode: "9990" }), (e) => {
      assert.equal(e.status, 422);
      assert.equal(e.message, "TPI refused the pledging request (HTTP 400): SanctionNo is required.");
      assert.deepEqual(e.fields, { SanctionNo: "required" });
      return true;
    });
    const p = app();
    const out = await initiateAfterSave({ companyCode: "9990", srNo: "00000042" }, { p, account: { dematId: "1208160001234567" } });
    assert.deepEqual(out, { initiated: false, error: "TPI refused the pledging request (HTTP 400): SanctionNo is required.", status: 422 });
    // It read TPI for a duplicate first, then posted the body with the SrNo as SanctionNo.
    const post = box.calls.find((c) => c.method === "POST" && c.body.CustomerNo);
    assert.equal(post.body.SanctionNo, "42");
  } finally {
    box.restore();
  }
});

test("Save and Initiate Pledging checks the TPI body and TPI itself before SAP is written", async () => {
  // The application the save would make, from the sample workspace and SAP's lists.
  const s = seed();
  const u = { username: "maker", role: "maker" };
  const pre = {
    businessPartner: { partner: "1000000042", name: "Acme Infra Ltd", customerType: "Organization" },
    collateralMaster: [
      { id: "Bond/200300", entitySet: "Bond", securityClass: "200300", productType: "23B", longName: "Prime Industries 8.5% NCD", isin: "INE002A07018", ltvPercent: 50, lendable: true },
    ],
  };
  const b = {
    companyCode: "1000",
    partner: "1000000042",
    requested: 100000,
    startDate: "2026-10-01",
    endDate: "2027-09-30",
    loanType: "LAS",
    initiatePledging: true,
    collateralLines: [{ productType: "23B", entitySet: "Bond", securityClass: "200300", quantity: 10, collateralValue: 200000, ltvPercent: 50 }],
  };
  const reads = [];
  const ok = await pledgingPreflight(s, u, b, { demat: async (bp) => (reads.push(bp), { dematId: "1208160001234567" }), read: async () => list([]) })(pre);
  assert.deepEqual(reads, ["1000000042"]);
  assert.equal(ok.account.dematId, "1208160001234567");
  assert.deepEqual([ok.p.companyCode, ok.p.partner, ok.p.collateralLines[0].isin], ["1000", "1000000042", "INE002A07018"]);
  assert.equal(s.proposals.some((p) => p.partner === "1000000042" && p.companyCode === "1000"), false, "the workspace itself is untouched");
  // Before the save SAP has numbered no line, so the line number is not asked for yet.
  assert.equal(ok.p.collateralLines[0].lineNo || "", "");
  // After the save, the body carries SAP's SrNo as SanctionNo and each line SAP's LineNum as LineNo
  // (TPI requires it, 2026-11-17: "Collateral 1: LineNo is required").
  const posted = [];
  const deps = {
    read: async () => list(posted.length ? [{ ...tpiRecord([line("01", "Initiated")], "10000004"), CompanyCode: "1000" }] : []),
    post: async (body) => (posted.push(body), { status: 201, answer: null }),
  };
  const out = await initiateAfterSave({ companyCode: "1000", srNo: "10000004", lineNos: ["10000034"] }, ok, deps);
  assert.deepEqual(
    [out.initiated, out.confirmed, posted[0].SanctionNo, posted[0].Collateral[0].DematNumber, posted[0].Collateral[0].LineNo],
    [true, true, "10000004", "1208160001234567", "10000034"],
  );
  // SAP's answer without a line number: never sent with a blank LineNo; the save stands, the maker initiates again.
  posted.length = 0;
  const unnumbered = await initiateAfterSave({ companyCode: "1000", srNo: "10000005", lineNos: [""] }, ok, deps);
  assert.deepEqual([unnumbered.initiated, unnumbered.status, posted.length], [false, 422, 0]);
  assert.match(unnumbered.error, /line number \(SAP has not numbered the line\)/);
  // No demat for the customer: not needed (human, 2026-11-04), the save goes ahead.
  const noDemat = await pledgingPreflight(s, u, b, { demat: async () => null, read: async () => list([]) })(pre);
  assert.equal(noDemat.account, null);
  // TPI down: refused before the save as well.
  await assert.rejects(
    pledgingPreflight(s, u, b, {
      demat: async () => ({ dematId: "1208160001234567" }),
      read: async () => {
        throw Object.assign(new Error("TPI's collateral pledging API could not be reached (ECONNREFUSED)."), { status: 503 });
      },
    })(pre),
    (e) => e.status === 503 && /Nothing was saved.$/.test(e.message),
  );
});

test("the checker decides only a Pledged application: TPI read again, 409 otherwise, 503 when TPI is down", async () => {
  const p = app();
  const s = { proposals: [p] };
  const decide = (action, records, read) => checkPledgedForChecker(s, action, { id: p.id }, { read: read || (async () => list(records)) });
  for (const action of ["proposalAdvance", "proposalReject", "proposalReverse"]) {
    await assert.rejects(decide(action, []), (e) => e.status === 409 && /has not been initiated for collateral pledging/.test(e.message));
    await assert.rejects(decide(action, [tpiRecord([line("01", "Initiated")])]), (e) => e.status === 409 && /still awaiting collateral pledging in TPI/.test(e.message));
    await assert.rejects(decide(action, [tpiRecord([line("09", "On hold")])]), (e) => e.status === 409 && /"On hold", not Pledged/.test(e.message));
    await assert.rejects(
      decide(action, [], async () => {
        throw Object.assign(new Error("TPI's collateral pledging API could not be reached (ECONNREFUSED)."), { status: 503 });
      }),
      (e) => e.status === 503 && /could not be read, so the decision was not made/.test(e.message),
    );
    await decide(action, [tpiRecord([line("02", "Pledged")])]);
  }
  // The read is fresh, every time.
  const asked = [];
  await checkPledgedForChecker(s, "proposalReject", { id: p.id }, { read: async (o) => (asked.push(o), list([tpiRecord([line("02", "Pledged")])])) });
  assert.deepEqual(asked, [{ fresh: true }]);
  // Other actions, and an application no longer pending, do not read TPI at all.
  const never = async () => assert.fail("TPI read");
  await checkPledgedForChecker(s, "proposalEdit", { id: p.id }, { read: never });
  await checkPledgedForChecker({ proposals: [{ ...p, returned: true }] }, "proposalReject", { id: p.id }, { read: never });
});

test("the workspace snapshot carries TPI's records of LAS's applications only, or why TPI could not be read", () => {
  const s = { proposals: [app()] };
  const snap = pledgingSnapshot(s, { list: list([tpiRecord([line("02", "Pledged")]), tpiRecord([line("02", "Pledged")], "100000001")]) });
  assert.deepEqual(snap.records.map((r) => r.sanctionNo), ["42"]);
  assert.deepEqual([snap.source, snap.recordCount, snap.truncated], ["tpi", 2, false]);
  assert.deepEqual(pledgingSnapshot(s, { error: "TPI down" }), { source: "tpi", error: "TPI down", records: [] });
});
