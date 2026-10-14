import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { buildReceiptPayload, receiptFromSap, receiptPath } from "../server/integrations/sap/receipt.mjs";
import { command } from "../server/services/index.mjs";

/*
 * Receipts live in ZFS_LAS_WEB_T007 (ZAPI_FS_LAS_WEB_T007_O4, entity LasWebReceipt): the
 * maker's submission POSTs one row per receipt, all or nothing, and SAP numbers each
 * (ZFS_LAS03); the checker's decision PATCHes the row's Zstatus with its ETag.
 */
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
const ETAG = 'W/"SADL-202610140900"';

function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-rcpt-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 500, base: fake.base, defaults: { ProductType: "LAS" } };
  writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasReceipt: svc } }));
  return file;
}
async function live(options, fn) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const fake = await startFakeSap(options);
  try {
    await fn(fake, config(fake));
  } finally {
    await fake.close();
  }
}
/* A facility SAP approved, with an approved drawdown and its TRM deal. */
function facility(s) {
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352", currency: "INR" });
  const d = { id: "1000/10000035", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } };
  s.requests.push(d);
  return { p, d };
}
const row = (over = {}) => ({
  companyCode: "1000",
  customer: "0700000121",
  sanctionNo: "100352",
  disbursement: "1000/10000035",
  purpose: "08",
  utrType: "N",
  utrNo: "UTR-SAP-1",
  date: "2026-10-14",
  amount: 2500.5,
  ...over,
});
/* SAP's row as it answers a create: the body, numbered. */
const saved = (body, srNo) => ({ ...body, SrNo: srNo, LocalLastChangedAt: "2026-10-14T09:00:00Z" });

test("a receipt's create body: SAP's keys, the TRM deal as DisbursementNo, Amount as a two-decimal string", () => {
  const body = buildReceiptPayload(
    { companyCode: "1000", customerCode: "0700000121", sanctionNo: "100352", disbursementDeal: "70000008", date: "2026-10-14", utrType: "N", utrNo: "UTR-1", purpose: "08", amount: 2500.5, createdBy: "maker" },
    { productType: "LAS", currency: "INR" },
    new Date("2026-10-14T09:15:30Z"),
  );
  assert.deepEqual(body, {
    CompanyCode: "1000",
    CustomerNo: "0700000121",
    ProductType: "LAS",
    SanctionNo: "100352",
    CollateralID: "",
    DisbursementNo: "70000008",
    ZrecDate: "2026-10-14",
    UtrType: "N",
    UtrNo: "UTR-1",
    Zpurpose: "08",
    Amount: "2500.50",
    Currency: "INR",
    Zstatus: "01",
    CreatedBy: "maker",
    CreatedDate: "2026-10-14",
    CreatedTime: "09:15:30",
  });
  // SrNo is SAP's (ZFS_LAS03): never sent.
  assert.equal("SrNo" in body, false);
  // A receipt with no sanction or disbursement sends those keys blank.
  const bare = buildReceiptPayload({ companyCode: "1000", customerCode: "0700000121", date: "2026-10-14", utrType: "R", utrNo: "U", purpose: "01", amount: 1, createdBy: "maker" });
  assert.deepEqual([bare.SanctionNo, bare.DisbursementNo, bare.Amount], ["", "", "1.00"]);
  // Amount is 13 characters in SAP.
  assert.throws(() => buildReceiptPayload({ amount: 10000000000 }), /13-character Amount/);
});

test("a row read back: SAP's status, the LAS users who made and decided it, joined to its sanction and drawdown", () => {
  const s = seed();
  const { p, d } = facility(s);
  const base = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08", Amount: "2500.50", Currency: "INR", CreatedBy: "MAKER", CreatedDate: "2026-10-14", CreatedTime: "09:00:00" };
  const pending = receiptFromSap({ ...base, Zstatus: "01" }, s);
  assert.equal(pending.id, "1000/10000001");
  assert.equal(pending.srNo, "10000001");
  assert.equal(pending.status, "Pending");
  // SAP drops leading zeros (ALPHA); the join compares unpadded.
  assert.equal(pending.proposalId, p.id);
  assert.equal(pending.disbursementId, d.id);
  assert.equal(pending.amount, 2500.5);
  assert.equal(pending.createdBy, "maker");
  assert.equal(pending.customerName, "Acme Infra Limited");
  assert.equal(pending.sapKey.SrNo, "10000001");

  const approved = receiptFromSap({ ...base, Zstatus: "02", ChangedBy: "CHECKER", ChangedDate: "2026-10-14", ChangedTime: "10:00:00" }, s);
  assert.deepEqual([approved.status, approved.approvedBy], ["Approved", "checker"]);
  const rejected = receiptFromSap({ ...base, Zstatus: "03", ChangedBy: "CHECKER", ChangedDate: "2026-10-14", ChangedTime: "10:00:00", Remark: "WRONG UTR" }, s);
  assert.deepEqual([rejected.status, rejected.rejectedBy, rejected.reason], ["Rejected", "checker", "WRONG UTR"]);
  // The maker cannot decide a receipt read back from SAP: the four-eyes rule holds.
  s.receipts = [pending];
  assert.throws(() => command(structuredClone(s), { username: "maker", role: "admin" }, "receiptApprove", { id: pending.id }), /Maker and checker must be different users/);
});

test("a submission POSTs one row per receipt and returns SAP's numbers", async () => {
  let n = 0;
  await live({ respond: (payload) => ({ status: 201, body: saved(payload, String(10000000 + ++n)) }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    const pre = await prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "UTR-SAP-2", sanctionNo: "", disbursement: "", amount: 100 })] }, cfg);
    assert.deepEqual(pre.receipts, [
      { companyCode: "1000", srNo: "10000001" },
      { companyCode: "1000", srNo: "10000002" },
    ]);
    assert.deepEqual(fake.state.requests.map((r) => [r.method, r.path.split("/").pop()]), [["POST", "LasWebReceipt"], ["POST", "LasWebReceipt"]]);
    assert.deepEqual(fake.state.posts.map((b) => [b.DisbursementNo, b.SanctionNo, b.Amount, b.CreatedBy]), [["70000008", "100352", "2500.50", "maker"], ["", "", "100.00", "maker"]]);
  });
});

test("a submission is checked whole before SAP sees it, and SAP keeps all of it or none", async () => {
  // A bad row: nothing reaches SAP.
  await live({ respond: () => ({ status: 201, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    await assert.rejects(prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "x".repeat(23) })] }, cfg), /Receipt 2: UTR No. may have at most 22 characters/);
    assert.equal(fake.state.requests, undefined);
  });
  // SAP refuses the second row: the first is deleted again, with its ETag.
  let first;
  const sets = {};
  await live(
    {
      sets,
      respond: (payload, url, method) => {
        if (method === "DELETE") return { status: 204, body: {} };
        if (!first) {
          first = saved(payload, "10000001");
          sets[receiptPath(first)] = () => ({ status: 200, body: { ...first, "@odata.etag": ETAG } });
          return { status: 201, body: first };
        }
        return { status: 400, body: { error: { message: "UTR type is invalid" } } };
      },
    },
    async (fake, cfg) => {
      const s = seed();
      facility(s);
      await assert.rejects(
        prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "UTR-SAP-2" })] }, cfg),
        /Nothing was submitted. SAP did not save receipt 2 \(UTR UTR-SAP-2\): UTR type is invalid The 1 receipt SAP had already saved \(10000001\) was removed again/,
      );
      const writes = fake.state.requests.map((r) => [r.method, r.ifMatch]);
      assert.deepEqual(writes, [["POST", undefined], ["POST", undefined], ["DELETE", ETAG]]);
    },
  );
});

test("the checker's Approve and Reject PATCH Zstatus with the row's ETag; the maker cannot decide", async () => {
  const sapRow = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08", Amount: "2500.50", Currency: "INR", Zstatus: "01", CreatedBy: "MAKER", CreatedDate: "2026-10-14", CreatedTime: "09:00:00" };
  const sets = { [receiptPath(sapRow)]: () => ({ status: 200, body: { ...sapRow, "@odata.etag": ETAG } }) };
  await live({ sets, respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    const id = "1000/10000001";
    // Four eyes, before any write.
    await assert.rejects(prepareCommand(s, { username: "maker", role: "admin" }, "receiptApprove", { id }, cfg), /Maker and checker must be different users/);
    assert.equal(fake.state.requests, undefined);

    const approved = await prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    assert.deepEqual(approved.receiptDecision, { srNo: "10000001", companyCode: "1000", status: "02" });
    const [patch] = fake.state.requests;
    assert.equal(patch.method, "PATCH");
    assert.equal(patch.ifMatch, ETAG);
    assert.match(patch.path, /LasWebReceipt\(CompanyCode='1000',CustomerNo='700000121',ProductType='LAS',SanctionNo='100352',CollateralID='',DisbursementNo='70000008',ZrecDate=2026-10-14,SrNo='10000001'\)$/);
    assert.equal(patch.payload.Zstatus, "02");
    assert.equal(patch.payload.ChangedBy, "checker");
    assert.equal("Remark" in patch.payload, false);

    // A rejection needs its reason, which goes to Remark.
    await assert.rejects(prepareCommand(s, checker, "receiptReject", { id }, cfg), /Rejection reason/);
    await prepareCommand(s, checker, "receiptReject", { id, reason: "Wrong UTR" }, cfg);
    assert.deepEqual([fake.state.requests[1].payload.Zstatus, fake.state.requests[1].payload.Remark], ["03", "Wrong UTR"]);
  });
  // Decided in SAP meanwhile: refused, nothing written.
  const decided = { ...sapRow, Zstatus: "02" };
  await live({ sets: { [receiptPath(decided)]: () => ({ status: 200, body: { ...decided, "@odata.etag": ETAG } }) }, respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    await assert.rejects(prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg), /already been decided in SAP/);
    assert.equal(fake.state.requests, undefined);
  });
});

test("a double Approve on one receipt reaches SAP once; the second is refused at once", async () => {
  const sapRow = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08", Amount: "2500.50", Currency: "INR", Zstatus: "01", CreatedBy: "MAKER", CreatedDate: "2026-10-14", CreatedTime: "09:00:00" };
  const sets = { [receiptPath(sapRow)]: () => ({ status: 200, body: { ...sapRow, "@odata.etag": ETAG } }) };
  await live({ sets, respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    const id = "1000/10000001";
    // Both clicks land before SAP has answered the first.
    const first = prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    const second = prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    await assert.rejects(second, (e) => /already being decided in SAP/.test(e.message) && e.status === 409);
    assert.deepEqual((await first).receiptDecision, { srNo: "10000001", companyCode: "1000", status: "02" });
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["PATCH"], "one decision written");
    // Once the first has finished, the receipt can be acted on again (here: SAP still says pending).
    await prepareCommand(s, checker, "receiptApprove", { id }, cfg);
  });
});
