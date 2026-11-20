import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { recorder } from "./helpers/fake-portal.mjs";

/*
 * A customer's Demat details before a sanction and its Bank details before a drawdown (human, 2026-11-20): read from the
 * customer's T009 row, refused with the missing fields named (409, details), updated by the maker's "Update details"
 * (only what the row holds empty), and checked in prepareCommand, which the maker's form and the portal both go through.
 * A stand-in LasWebTP only.
 */
const lasWeb = await startFakeLasWeb();
const dir = mkdtempSync(path.join(tmpdir(), "las-readiness-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_READINESS_PASSWORD = "secret";
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { sap: { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_READINESS_PASSWORD" } },
    services: { lasWeb: { kind: "odata", auth: "sap", client: "100", tlsVerify: false, timeoutMs: 2000, base: lasWeb.base } },
  }),
);
const { readiness, assertReady, completeDetails } = await import("../server/integrations/customer-readiness.mjs");
const { prepareCommand } = await import("../server/integrations/sap/customer.mjs");
const controller = await import("../server/controllers/customer-readiness.controller.mjs");
const { MISSING_CODE } = await import("../server/services/customer-readiness-rules.mjs");
test.after(() => lasWeb.close());

const row = (requestId, bp, extra = {}) =>
  lasWeb.state.rows.push({ RequestID: requestId, BusinessPartner: bp, ClientName: "Kestrel", Pan: "AAKCK1234Q", status: "02", __v: 1, ...extra });
const held = (requestId) => lasWeb.state.rows.find((r) => r.RequestID === requestId);

row("1000000601", "300000601", { demat_id: "IN30021412345678", dp_id: "IN300214", bo_id: "IN30021412345678", depository: "NSDL", AcNo: "50100123456789", AcName: "Kestrel", BankName: "HDFC Bank", Branch: "Mumbai", Ifsc: "HDFC0001234" });
row("1000000602", "300000602", { demat_id: "IN30021412345678", dp_id: "", bo_id: "", depository: "" });

test("readiness names what the customer's record leaves empty, by kind", async () => {
  assert.deepEqual(await readiness("300000601", "demat"), { found: true, requestId: "1000000601", missing: [] });
  assert.deepEqual((await readiness("300000602", "demat")).missing.map((m) => m.label), ["DP ID", "BO ID", "Depository"]);
  assert.deepEqual((await readiness("300000602", "bank")).missing.map((m) => m.label), ["Account Holder", "Bank", "Branch", "Account No", "IFSC"]);
  // A partner shown as the screens show it, and one with no T009 row (nothing LAS can read or update: not held back).
  assert.equal((await readiness("300000602 – KESTREL", "demat")).found, true);
  assert.deepEqual(await readiness("300000999", "demat"), { found: false, requestId: "", missing: [] });
});

test("a missing detail is a 409 that carries the fields for the screen", async () => {
  await assert.rejects(assertReady("300000602", "demat"), (e) => e.status === 409 && e.details.code === MISSING_CODE && e.details.kind === "demat" && e.details.partner === "300000602" && e.details.missing.length === 3 && /DP ID, BO ID and Depository/.test(e.message));
  await assertReady("300000601", "demat");
  await assertReady("300000601", "bank");
});

test("prepareCommand holds a sanction without Demat details and a drawdown without Bank details, before anything is written", async () => {
  const writes = lasWeb.state.posts.length + lasWeb.state.patches.length;
  await assert.rejects(prepareCommand({ proposals: [] }, { username: "m" }, "proposalCreate", { partner: "300000602", companyCode: "1000" }), (e) => e.details?.kind === "demat");
  const s = { proposals: [{ id: "1000/1", partner: "300000602" }, { id: "1000/2", partner: "300000601" }] };
  await assert.rejects(prepareCommand(s, { username: "m" }, "drawdownRequest", { proposalId: "1000/1" }), (e) => e.details?.kind === "bank");
  assert.equal(lasWeb.state.posts.length + lasWeb.state.patches.length, writes);
});

test("Update details writes only what the row holds empty, in the shapes SAP keeps, and never replaces a value", async () => {
  await assert.rejects(completeDetails("300000602", "demat", { dp_id: "12", depository: "XYZ" }, "maker"), (e) => e.status === 400 && e.field === "dp_id");
  const r = await completeDetails("300000602", "demat", { demat_id: "OTHER000", dp_id: " in300214 ", bo_id: "1208160000123456", depository: "cdsl" }, "maker");
  assert.deepEqual(r.filled.sort(), ["bo_id", "depository", "dp_id"]);
  assert.deepEqual(r.missing, []);
  const saved = held("1000000602");
  assert.deepEqual([saved.demat_id, saved.dp_id, saved.bo_id, saved.depository, saved.ChangedBy], ["IN30021412345678", "IN300214", "1208160000123456", "CDSL", "maker"]);
  await assertReady("300000602", "demat");
  // Bank details: the account number is digits, the IFSC is upper-cased.
  await assert.rejects(completeDetails("300000602", "bank", { bank_account_no: "12AB" }, "maker"), (e) => e.field === "bank_account_no");
  const bank = await completeDetails("300000602", "bank", { account_holder_name: "Kestrel", bank_name: "HDFC Bank", branch_name: "Pune", bank_account_no: "5010 0123 4567", ifsc_code: "hdfc0001234" }, "maker");
  assert.equal(bank.missing.length, 0);
  assert.deepEqual([saved.AcNo, saved.Ifsc, saved.Branch], ["501001234567", "HDFC0001234", "Pune"]);
  await assert.rejects(completeDetails("300000999", "demat", { dp_id: "IN300214" }, "maker"), { status: 404 });
});

test("the API reads for anyone signed in and updates for a maker only", async () => {
  row("1000000603", "300000603", {});
  const post = (user, body) => {
    const res = recorder();
    return controller.postCompleteCustomerDetails({ req: Readable.from([Buffer.from(JSON.stringify(body))]), res, user }).then(() => res.json());
  };
  await assert.rejects(post({ username: "c", role: "checker" }, { partner: "300000603", kind: "demat", values: {} }), { status: 403 });
  const out = await post({ username: "m", role: "maker" }, { partner: "300000603", kind: "demat", values: { demat_id: "IN30021499999999", dp_id: "IN300214", bo_id: "IN30021499999999", depository: "NSDL" } });
  assert.deepEqual(out, { filled: ["demat_id", "dp_id", "bo_id", "depository"], missing: [] });
  const res = recorder();
  await controller.getCustomerReadiness({ res, url: new URL("http://las/x?partner=300000603&kind=bank") });
  assert.equal(res.json().missing.length, 5);
});
