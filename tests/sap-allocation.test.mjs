import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { readBook } from "../server/integrations/sap/allocation.mjs";
import { ALLOCATE_ACTION, receiptFromSap, receiptPath } from "../server/integrations/sap/receipt.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";

/*
 * Receipt allocation (L-775): SAP's action `allocate` on the receipt pays its dues and writes
 * T008, T007 and T013; LAS calls it per receipt, oldest first, and reports SAP's split as what
 * each due's ZaAmt gained, read back by the new Allocation No. (ZallNo).
 */
const checker = { username: "checker", role: "checker" },
  maker = { username: "maker", role: "maker" };

const flowRow = (over = {}) => ({
  Zbukrs: "1000", Zcustomer: "700000121", Zranl: "", ZdisburseRfha: "70000008", ZpayDate: "2026-10-01",
  Zsno: "0", ZcDate: "2026-09-01", ZcTime: "09:00:00", ZtransFlow: "2", Zflow: "1200", ZsanctionNo: "",
  ZflowDesc: "Interest Due", ZdueDate: "2026-10-01", Zpriority: "2", Zamt: 1000, ZaAmt: 0, ZbAmt: 0, ZaFull: false,
  Zcurr: "", ZallNo: "0", ZrecNo: "0", ZrecDate: null, ZallocDate: null, ...over,
});
const receiptRow = (over = {}) => ({
  CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "",
  DisbursementNo: "", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08",
  Amount: "600.00", Currency: "INR", Zstatus: "02", ZbAmt: "0.00", ZaFull: false, ZallcNo: "0",
  ZcancFlag: false, ZcancApp: "", ZwriteOff: "", CreatedBy: "MAKER", ChangedBy: "CHECKER", ...over,
});

/* $filter as the fake understands it: clauses joined by " and ", each `col op v` (eq, le). */
const matches = (row, filter) =>
  filter.split(" and ").filter(Boolean).every((c) => {
    const m = c.trim().match(/^(\w+) (eq|le) (.*)$/);
    if (!m) return false;
    const have = String(row[m[1]] ?? ""), want = m[3].replace(/^'|'$/g, "");
    return m[2] === "eq" ? have === want : have <= want;
  });

/* A fake SAP holding T008 and T007. Its `allocate` first carries each due's advance (ZaAmt
   beyond Zamt) to the eligible open dues, then pays every eligible due in array order, as SAP's
   queue would for these simple cases, and leaves what the receipt has left on the last due it
   paid; ZbAmt is signed (ZaAmt − Zamt). `refuse(srNo)` answers SAP's refusal instead; `slow`
   delays the action. */
async function live({ flows, receipts, refuse, slow, readbackFails, unknown, noAllocNo }, fn) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const db = { flows: flows.map((f) => ({ ...f })), receipts: receipts.map((r) => ({ ...r })) };
  let next = 1000000000;
  const sets = {
    AllocationItem: (url) => (readbackFails?.(url.searchParams.get("$filter") || "") ? { status: 500, body: { error: { message: "boom" } } } : { status: 200, body: { value: db.flows.filter((f) => matches(f, url.searchParams.get("$filter") || "")).map((f) => ({ ...f })) } }),
    LasWebReceipt: () => ({ status: 200, body: { value: db.receipts.map((r) => ({ ...r })) } }),
  };
  for (const r of receipts) sets[receiptPath(r)] = () => ({ status: 200, body: { ...db.receipts.find((x) => x.SrNo === r.SrNo), "@odata.etag": `W/"rcpt-${r.SrNo}"` } });
  const respond = async (payload, url) => {
    if (slow) await new Promise((r) => setTimeout(r, 80));
    const where = decodeURIComponent(url.pathname);
    if (!where.endsWith(ALLOCATE_ACTION)) return { status: 405, body: { error: { message: "not expected" } } };
    const r = db.receipts.find((x) => where.includes(`SrNo='${x.SrNo}'`));
    const no = refuse?.(r.SrNo);
    if (no) return { status: 400, body: { error: { code: "ZFS_TRM_MSG/151", message: no } } };
    if (unknown?.(r.SrNo)) return { status: 502, body: { error: { message: "gateway timeout" } } };
    // SAP pays dues on or before the allocation date (L-782); the receipt's own date when none is sent.
    const asOf = payload?.AllocationDate || r.ZrecDate;
    const allocationNo = noAllocNo ? "0" : String(next++);
    const cents = (v) => Math.round(Number(v) * 100);
    const put = (f, applied) => Object.assign(f, { ZaAmt: applied / 100, ZbAmt: (applied - cents(f.Zamt)) / 100, ZaFull: applied >= cents(f.Zamt), ZallNo: allocationNo });
    const open = (f) => (f.Zpriority === "0" || f.ZpayDate > asOf ? 0 : Math.max(0, cents(f.Zamt) - cents(f.ZaAmt)));
    // 1 The carry: each advance pays the open eligible dues.
    for (const src of db.flows) {
      for (const t of db.flows) {
        const x = Math.min(cents(src.ZaAmt) - cents(src.Zamt), open(t));
        if (t === src || x <= 0) continue;
        put(src, cents(src.ZaAmt) - x);
        put(t, cents(t.ZaAmt) + x);
        t.ZrecNo = src.ZrecNo;
      }
    }
    // 2 The receipt; 3 what it has left goes onto the last due it paid.
    let left = Math.round((Number(r.Amount) - (r.ZbAmt !== "0.00" ? Number(r.Amount) - Number(r.ZbAmt) : 0)) * 100);
    let last;
    for (const f of db.flows) {
      const piece = Math.min(open(f), left);
      if (piece <= 0) continue;
      left -= piece;
      put(f, cents(f.ZaAmt) + piece);
      f.ZrecNo = r.SrNo;
      last = f;
    }
    if (last && left > 0) {
      put(last, cents(last.ZaAmt) + left);
      left = 0;
    }
    Object.assign(r, { ZbAmt: (left / 100).toFixed(2), ZaFull: left <= 0, ZallcNo: allocationNo });
    return { status: 200, body: { ...r } };
  };
  const fake = await startFakeSap({ sets, respond });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-alloc-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 2000, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { lasAllocation: { ...svc, defaults: { Currency: "INR" } }, lasReceipt: { ...svc, defaults: { ProductType: "LAS" } } },
    }),
  );
  try {
    await fn({ db, cfg: file, requests: () => fake.state.requests || [] });
  } finally {
    await fake.close();
  }
}
/* Facility 100352 with drawdown 70000008 (started 2026-09-15), and the receipts as SAP holds them. */
function workspace(db) {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352", currency: "INR" });
  s.requests.push({ id: "1000/10000035", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1, createdBy: "maker", sapSrNo: "10000035", terms: { startDate: "2026-09-15" }, sapInstrument: { number: "70000008", companyCode: "1000" } });
  s.receipts = db.receipts.map((r) => receiptFromSap(r, s));
  return s;
}
const allocate = (s, u, receiptIds, cfg, allocationDate = "2026-10-14") => prepareCommand(s, u, "allocationPost", { receiptIds, allocationDate }, cfg);

test("the book: open dues with SAP's priority; no priority (1106) left out; sanction and disbursement date from the drawdown", async () => {
  const flows = [
    flowRow({ ZtransFlow: "1", Zflow: "1106", Zpriority: "0", ZpayDate: "2026-09-15", Zamt: 100000 }),
    flowRow(),
    flowRow({ ZtransFlow: "3", Zflow: "1120", Zpriority: "4", Zamt: 5000, ZaAmt: 1000 }),
    flowRow({ ZtransFlow: "4", ZaFull: true, ZaAmt: 1000 }),
    // Paid, holding a 250 advance: in the book, for the carry.
    flowRow({ ZtransFlow: "5", ZaFull: true, ZaAmt: 1250, ZbAmt: 250 }),
    flowRow({ ZdisburseRfha: "70000099", ZtransFlow: "1", Zflow: "1106", Zpriority: "0", ZpayDate: "2026-08-01" }),
    flowRow({ ZdisburseRfha: "70000099", ZtransFlow: "2" }),
  ];
  await live({ flows, receipts: [receiptRow()] }, async ({ db, cfg }) => {
    const book = await readBook(workspace(db), { companyCode: "1000" }, { allocation: loadServices(cfg).get("lasAllocation") });
    assert.deepEqual(
      book.map((f) => [f.disbursementNo, f.flowType, f.priority, f.sanctionNo, f.disbursementDate, f.amount, f.allocated, f.remaining, f.advance]),
      [
        ["70000008", "1200", 2, "100352", "2026-09-15", 1000, 0, 1000, 0],
        ["70000008", "1120", 4, "100352", "2026-09-15", 5000, 1000, 4000, 0],
        ["70000008", "1200", 2, "100352", "2026-09-15", 1000, 1250, 0, 250],
        // No drawdown in LAS: dated by its earliest flow, the payout.
        ["70000099", "1200", 2, "", "2026-08-01", 1000, 0, 1000, 0],
      ],
    );
  });
});

test("allocate: SAP's action on the receipt with its ETag, then each due's share read back by the Allocation No.", async () => {
  const flows = [flowRow({ Zamt: 1000, ZaAmt: 100 }), flowRow({ ZtransFlow: "3", Zflow: "1120", Zpriority: "4", Zamt: 5000 })];
  await live({ flows, receipts: [receiptRow()] }, async ({ db, cfg, requests }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001"], cfg);
    const [r] = allocationRun.results;
    assert.deepEqual([r.status, r.srNo, r.basis, r.allocationNo, r.received, r.allocated, r.remaining, r.full], ["S", "10000001", "sanction", "1000000000", 600, 600, 0, true]);
    // 900 was open on the interest due: it got 600 of it, the final repayment nothing; 300 still owed (−).
    assert.deepEqual(r.dues.map((d) => [d.flowType, d.dueAmount, d.allocation, d.balance, d.full]), [["1200", 1000, 600, -300, false]]);
    assert.equal(r.advance, 0);
    const post = requests().find((x) => x.method === "POST");
    assert.match(decodeURIComponent(post.path), new RegExp(`SrNo='10000001'\\)/${ALLOCATE_ACTION.replace(/\./g, "\\.")}$`));
    assert.equal(post.ifMatch, 'W/"rcpt-10000001"');
    // LAS writes nothing itself: no PATCH to T008 or T007.
    assert.equal(requests().filter((x) => x.method === "PATCH").length, 0);
  });
});

test("several receipts: oldest first; SAP's refusal of one passes through and the next is still allocated", async () => {
  const receipts = [
    receiptRow({ SrNo: "10000002", UtrNo: "UTR-2", ZrecDate: "2026-10-14" }),
    receiptRow({ SrNo: "10000001", ZrecDate: "2026-09-20" }),
  ];
  await live({ flows: [flowRow({ Zamt: 5000 })], receipts, refuse: (sr) => sr === "10000001" && "No open dues on or before 20.09.2026 for Sanction 100352" }, async ({ db, cfg }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000002", "1000/10000001"], cfg);
    assert.deepEqual(allocationRun.results.map((r) => [r.srNo, r.status]), [["10000001", "E"], ["10000002", "S"]]);
    assert.match(allocationRun.results[0].message, /No open dues on or before 20\.09\.2026 for Sanction 100352/);
  });
});

test("nothing allocated: SAP's reason as the error", async () => {
  await live({ flows: [flowRow()], receipts: [receiptRow()], refuse: () => "No open dues on or before 14.10.2026 for Sanction 100352" }, async ({ db, cfg }) => {
    await assert.rejects(allocate(workspace(db), checker, ["1000/10000001"], cfg), /Nothing was allocated\. Receipt 10000001: No open dues on or before 14\.10\.2026/);
  });
});

test("checker only, approved receipts only, and one allocation of a receipt at a time", async () => {
  await live({ flows: [flowRow()], receipts: [receiptRow(), receiptRow({ SrNo: "10000003", UtrNo: "UTR-3", Zstatus: "01" })], slow: true }, async ({ db, cfg, requests }) => {
    const s = workspace(db);
    await assert.rejects(allocate(s, maker, ["1000/10000001"], cfg), /Your role cannot perform this action/);
    await assert.rejects(allocate(s, checker, ["1000/10000003"], cfg), /is not approved/);
    assert.equal(requests().length, 0); // refused before SAP
    const first = allocate(s, checker, ["1000/10000001"], cfg);
    await assert.rejects(allocate(s, checker, ["1000/10000001"], cfg), (e) => e.status === 409 && /already being allocated/.test(e.message));
    await first;
  });
});

test("customer-wise receipt: the paid dues come back in SAP's queue order (disbursement date first), not pay date", async () => {
  // Array order is the fake's pay order; 70000099 has no drawdown and is dated by its earliest flow (2026-08-01),
  // 70000008's drawdown started 2026-09-15, so SAP pays 70000099 first although it pays later in this array.
  const flows = [flowRow({ Zamt: 1000, ZpayDate: "2026-09-20" }), flowRow({ ZdisburseRfha: "70000099", Zamt: 1000, ZpayDate: "2026-10-01" }), flowRow({ ZdisburseRfha: "70000099", ZtransFlow: "1", Zflow: "1120", Zpriority: "4", Zamt: 1000, ZpayDate: "2026-08-01" })];
  await live({ flows, receipts: [receiptRow({ SanctionNo: "", Amount: "5000.00" })] }, async ({ db, cfg }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001"], cfg);
    const [r] = allocationRun.results;
    assert.deepEqual([r.status, r.basis], ["S", "customer"]);
    assert.deepEqual(r.dues.map((d) => [d.disbursementNo, d.payDate]), [["70000099", "2026-08-01"], ["70000099", "2026-10-01"], ["70000008", "2026-09-20"]]);
  });
});

test("the action POST answers 502: E with unknown, not a refusal, and SAP_ALLOCATION_UNKNOWN is logged", async () => {
  await live({ flows: [flowRow()], receipts: [receiptRow()], unknown: () => true }, async ({ db, cfg }) => {
    const logged = [];
    const orig = console.error;
    console.error = (...a) => logged.push(a.join(" "));
    try {
      await assert.rejects(allocate(workspace(db), checker, ["1000/10000001"], cfg), /Nothing was allocated/);
    } finally {
      console.error = orig;
    }
    assert.ok(logged.some((l) => l.startsWith("SAP_ALLOCATION_UNKNOWN") && l.includes("10000001")));
  });
  const receipts = [receiptRow({ SrNo: "10000001", ZrecDate: "2026-09-20" }), receiptRow({ SrNo: "10000002", UtrNo: "UTR-2" })];
  await live({ flows: [flowRow({ Zamt: 5000 })], receipts, unknown: (sr) => sr === "10000001" }, async ({ db, cfg }) => {
    const orig = console.error;
    console.error = () => {};
    let run;
    try {
      ({ allocationRun: run } = await allocate(workspace(db), checker, ["1000/10000001", "1000/10000002"], cfg));
    } finally {
      console.error = orig;
    }
    const [a, b] = run.results;
    assert.deepEqual([a.status, a.unknown, a.srNo, a.companyCode], ["E", true, "10000001", "1000"]);
    assert.match(a.message, /may or may not have been posted\. Reload the receipts/);
    assert.equal(b.status, "S");
  });
});

test("a 2xx answer with a blank/zero Allocation No.: S with no Allocation No. and no dues, and no read-back by ZallNo", async () => {
  await live({ flows: [flowRow({ Zamt: 5000 })], receipts: [receiptRow()], noAllocNo: true }, async ({ db, cfg, requests }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001"], cfg);
    const [r] = allocationRun.results;
    assert.deepEqual([r.status, r.allocationNo, r.dues], ["S", "", []]);
    assert.equal(r.message, "SAP answered without an Allocation No.; the split cannot be shown. Reload the receipts.");
    assert.equal(r.full, true);
    assert.equal(requests().filter((x) => x.method === "GET" && /ZallNo/.test(x.path)).length, 0);
  });
});

test("a paid due whose T008 ZsanctionNo is blank reports the drawdown's own sanction, not the receipt's", async () => {
  await live({ flows: [flowRow({ Zamt: 1000 })], receipts: [receiptRow()] }, async ({ db, cfg }) => {
    const s = workspace(db);
    s.requests.find((x) => x.type === "Drawdown").sanctionNo = "100999";
    const { allocationRun } = await allocate(s, checker, ["1000/10000001"], cfg);
    assert.deepEqual(allocationRun.results[0].dues.map((d) => d.sanctionNo), ["100999"]);
  });
});

test("the split cannot be read back after SAP allocated: still S with the Allocation No. and a message; the next receipt is still allocated", async () => {
  const receipts = [receiptRow({ SrNo: "10000001", ZrecDate: "2026-09-20" }), receiptRow({ SrNo: "10000002", UtrNo: "UTR-2", ZrecDate: "2026-10-14" })];
  await live({ flows: [flowRow({ Zamt: 5000 })], receipts, readbackFails: (f) => f.includes("ZallNo eq '1000000000'") }, async ({ db, cfg }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001", "1000/10000002"], cfg);
    const [a, b] = allocationRun.results;
    assert.deepEqual([a.status, a.srNo, a.allocationNo, a.dues.length], ["S", "10000001", "1000000000", 0]);
    assert.match(a.message, /SAP allocated this receipt .*but the split could not be read/);
    assert.deepEqual([b.status, b.srNo], ["S", "10000002"]);
  });
});

test("allocation date (L-782): sent to SAP as AllocationDate; the excess is an advance (+) on the last due paid, carried to a later date's due", async () => {
  const flows = [flowRow({ ZpayDate: "2026-10-01", Zamt: 300 }), flowRow({ ZtransFlow: "3", ZpayDate: "2026-10-12", ZdueDate: "2026-10-12", Zamt: 200 })];
  const receipts = [receiptRow({ ZrecDate: "2026-10-01", Amount: "500.00" }), receiptRow({ SrNo: "10000002", UtrNo: "UTR-2", ZrecDate: "2026-10-12", Amount: "50.00" })];
  await live({ flows, receipts }, async ({ db, cfg, requests }) => {
    // As of 01-10: only the 01-10 due; the 200 beyond it is held on that due, X, ZbAmt +200; the receipt is used up.
    let { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001"], cfg, "2026-10-01");
    let [r] = allocationRun.results;
    assert.deepEqual([r.status, r.allocated, r.advance, r.remaining, r.full], ["S", 500, 200, 0, true]);
    assert.deepEqual(r.dues.map((d) => [d.payDate, d.allocation, d.balance, d.full]), [["2026-10-01", 500, 200, true]]);
    assert.deepEqual([db.flows[0].ZbAmt, db.flows[0].ZaFull], [200, true]);
    assert.deepEqual(requests().find((x) => x.method === "POST").payload, { AllocationDate: "2026-10-01" });
    // As of 12-10, with another receipt: the advance pays the 12-10 due first; the new receipt has nothing to pay and keeps its 50.
    ({ allocationRun } = await allocate(workspace(db), checker, ["1000/10000002"], cfg, "2026-10-12"));
    [r] = allocationRun.results;
    assert.deepEqual([r.status, r.received, r.allocated, r.advance, r.remaining, r.full], ["S", 50, 0, 0, 50, false]);
    assert.deepEqual(r.dues.map((d) => [d.payDate, d.allocation, d.balance, d.full]), [["2026-10-01", -200, 0, true], ["2026-10-12", 200, 0, true]]);
    assert.deepEqual(requests().filter((x) => x.method === "POST").at(-1).payload, { AllocationDate: "2026-10-12" });
  });
});

test("allocation date: required, not before a chosen receipt's date; nothing sent to SAP", async () => {
  await live({ flows: [flowRow()], receipts: [receiptRow()] }, async ({ db, cfg, requests }) => {
    const s = workspace(db);
    await assert.rejects(allocate(s, checker, ["1000/10000001"], cfg, ""), /Enter the allocation date/);
    await assert.rejects(allocate(s, checker, ["1000/10000001"], cfg, "2026-10-13"), /Receipt 10000001 is dated after the allocation date/);
    assert.equal(requests().filter((x) => x.method === "POST").length, 0);
  });
});

test("a future allocation date (L-786): accepted and sent to SAP, which pays the dues due by then", async () => {
  const flows = [flowRow({ ZpayDate: "2026-10-01", Zamt: 100 }), flowRow({ ZtransFlow: "3", ZpayDate: "2099-01-01", ZdueDate: "2099-01-01", Zamt: 200 })];
  await live({ flows, receipts: [receiptRow({ Amount: "250.00" })] }, async ({ db, cfg, requests }) => {
    const { allocationRun } = await allocate(workspace(db), checker, ["1000/10000001"], cfg, "2099-01-01");
    const [r] = allocationRun.results;
    assert.deepEqual([r.status, r.allocated, r.remaining], ["S", 250, 0]);
    assert.deepEqual(r.dues.map((d) => [d.payDate, d.allocation]), [["2026-10-01", 100], ["2099-01-01", 150]]);
    assert.deepEqual(requests().find((x) => x.method === "POST").payload, { AllocationDate: "2099-01-01" });
  });
});
