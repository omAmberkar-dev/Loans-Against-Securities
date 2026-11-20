import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { recorder } from "./helpers/fake-portal.mjs";

/*
 * A portal customer's request to update their Demat / Bank details (2026-11-21; integrations/portal-details-requests.mjs):
 * the portal's key only STORES the request; a maker applies it (the existing completeDetails: T009, only the empty fields)
 * or declines it. Most tests use a fake T009 behind `deps`; the last one runs the real readiness / completeDetails against a
 * stand-in LasWebTP to show the portal's POST writes nothing to SAP and the maker's Apply fills the row.
 * Imports only the new module, its controller and the readiness modules (the route table cannot load: see the report).
 */
const lasWeb = await startFakeLasWeb();
const dir = mkdtempSync(path.join(tmpdir(), "las-details-requests-"));
process.env.CUSTOMER_DETAILS_REQUEST_STORE = path.join(dir, "customer-details-requests.json");
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DETAILS_PASSWORD = "secret";
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { sap: { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DETAILS_PASSWORD" } },
    services: { lasWeb: { kind: "odata", auth: "sap", client: "100", tlsVerify: false, timeoutMs: 2000, base: lasWeb.base } },
  }),
);
const mod = await import("../server/integrations/portal-details-requests.mjs");
const { createDetailsRequest, deps, listDetailsRequests, makerDetailsRequestAction, portalReadiness, readRequests } = mod;
const controller = await import("../server/controllers/customer-portal-details.controller.mjs");
const { missingFields } = await import("../server/services/customer-readiness-rules.mjs");
const realDeps = { ...deps };
test.after(() => lasWeb.close());

// The fake T009: a partner's row by the columns the rules read.
const T009 = {
  100: { demat_id: "IN30021412345678", dp_id: "", bo_id: "", depository: "" },
  200: { demat_id: "IN30021412345678", dp_id: "IN300214", bo_id: "IN30021412345678", depository: "NSDL", AcNo: "50100123456789", AcName: "A", BankName: "B", Branch: "C", Ifsc: "HDFC0001234" },
  300: {},
};
const PARTNERS = { 7: "0000000100", 8: "0000000200", 9: null, 10: "0000000999", 11: "0000000300" };
const writes = [];
const COLUMNS = { demat_id: "demat_id", dp_id: "dp_id", bo_id: "bo_id", depository: "depository", account_holder_name: "AcName", bank_name: "BankName", branch_name: "Branch", bank_account_no: "AcNo", ifsc_code: "Ifsc" };
const rowOf = (partner) => T009[String(partner).replace(/^0+/, "")];
const fakeDeps = {
  findPartner: async (id) => PARTNERS[id] ?? null,
  readiness: async (partner, kind) => {
    const row = rowOf(partner);
    return row ? { found: true, requestId: "1", missing: missingFields(kind, row) } : { found: false, requestId: "", missing: [] };
  },
  completeDetails: async (partner, kind, values, by) => {
    writes.push({ partner, kind, values, by });
    const row = rowOf(partner);
    const filled = [];
    for (const [key, value] of Object.entries(values)) {
      if (String(row[COLUMNS[key]] ?? "").trim()) continue;
      row[COLUMNS[key]] = value;
      filled.push(key);
    }
    return { filled, missing: missingFields(kind, row) };
  },
};
const useFake = () => Object.assign(deps, fakeDeps);
useFake();
const reset = () => {
  rmSync(process.env.CUSTOMER_DETAILS_REQUEST_STORE, { force: true });
  writes.length = 0;
  T009[100] = { demat_id: "IN30021412345678", dp_id: "", bo_id: "", depository: "" };
  T009[300] = {};
  useFake();
};
const MAKER = { username: "maker1", role: "maker" };
const CHECKER = { username: "checker1", role: "checker" };
const DEMAT = { dp_id: " in300214 ", bo_id: "1208160000123456", depository: "cdsl" };
const BANK = { account_holder_name: "Kestrel", bank_name: "HDFC Bank", branch_name: "Pune", bank_account_no: "5010 0123 4567", ifsc_code: "hdfc0001234" };
const post = (o) => createDetailsRequest({ portalId: "7", kind: "demat", values: DEMAT, ...o });
const refused = async (fn, status, re) => {
  const e = await fn().then(() => null, (x) => x);
  assert.ok(e, "expected a refusal");
  assert.equal(e.status, status, e.message);
  if (re) assert.match(e.message, re);
  assert.equal(e.customerSafe, true);
  return e;
};

test("readiness: what T009 lacks by kind, the latest request of each kind, and nothing held back for an unknown customer", async () => {
  reset();
  const none = { found: false, demat: { missing: [], request: null }, bank: { missing: [], request: null } };
  assert.deepEqual(await portalReadiness("9"), none);
  // A partner with no T009 row: found false, nothing missing.
  assert.deepEqual(await portalReadiness("10"), none);
  const r = await portalReadiness("7");
  assert.equal(r.found, true);
  assert.deepEqual(r.demat.missing, [{ key: "dp_id", label: "DP ID" }, { key: "bo_id", label: "BO ID" }, { key: "depository", label: "Depository" }]);
  assert.equal(r.bank.missing.length, 5);
  assert.equal(r.demat.request, null);
  assert.deepEqual(await portalReadiness("8"), { found: true, demat: { missing: [], request: null }, bank: { missing: [], request: null } });
});

test("create: Requested, 201 shape, values cleaned, only the kind's keys, nothing the record holds, nothing written to SAP", async () => {
  reset();
  const out = await post({ values: { ...DEMAT, demat_id: "OTHER000", account_holder_name: "Not mine", junk: "x" } });
  assert.deepEqual(Object.keys(out).sort(), ["id", "kind", "requestedAt", "status"]);
  assert.match(out.id, /^DU-[0-9A-F]{8}$/);
  assert.equal(out.kind, "demat");
  assert.equal(out.status, "Requested");
  const [r] = readRequests().requests;
  assert.deepEqual([r.id, r.portalId, r.partner, r.kind, r.status], [out.id, "7", "100", "demat", "Requested"]);
  // Cleaned as completeDetails would; demat_id (held in T009) dropped; the bank key and the junk ignored.
  assert.deepEqual(r.values, { dp_id: "IN300214", bo_id: "1208160000123456", depository: "CDSL" });
  assert.equal(r.history.length, 1);
  assert.deepEqual(writes, []);
  // The readiness now shows the request, and no value.
  const ready = await portalReadiness("7");
  assert.deepEqual(ready.demat.request, { id: out.id, status: "Requested", requestedAt: out.requestedAt, remark: "" });
  assert.equal(ready.bank.request, null);
});

test("create: refusals are customer-readable (400 invalid / nothing given / wrong kind / bad id, 404 no customer, 409 duplicate / nothing to fill)", async () => {
  reset();
  const bad = await refused(() => post({ values: { dp_id: "12" } }), 400, /valid DP ID/);
  assert.equal(bad.field, "dp_id");
  await refused(() => post({ kind: "bank", values: { bank_account_no: "12AB" } }), 400, /6–17 digit account number/);
  await refused(() => post({ kind: "bank", values: { ifsc_code: "NOPE" } }), 400, /IFSC/);
  await refused(() => post({ values: { depository: "XYZ" } }), 400, /CDSL or NSDL/);
  await refused(() => post({ values: {} }), 400, /at least one/);
  await refused(() => post({ values: { dp_id: "  ", bo_id: null } }), 400, /at least one/);
  await refused(() => post({ values: { account_holder_name: "A bank key sent as demat" } }), 400, /at least one/);
  await refused(() => post({ values: null }), 400);
  await refused(() => post({ kind: "other" }), 400, /demat or bank/);
  await refused(() => post({ portalId: "abc" }), 400);
  await refused(() => post({ portalId: "9" }), 404);
  await refused(() => post({ portalId: "10" }), 404);
  assert.deepEqual(readRequests().requests, []);
  // Nothing empty for the keys sent: customer 8 holds every detail; customer 7 holds demat_id.
  await refused(() => post({ portalId: "8" }), 409, /already held/);
  await refused(() => post({ values: { demat_id: "IN30021499999999" } }), 409, /already held/);
  assert.deepEqual(readRequests().requests, []);
  // One open request per customer and kind; the other kind is separate; another customer is not blocked.
  await post();
  await refused(() => post(), 409, /already have a request/);
  await post({ kind: "bank", values: BANK });
  await post({ portalId: "11", values: { dp_id: "IN300214" } });
  assert.equal(readRequests().requests.length, 3);
});

test("maker apply: completeDetails under the maker's name, Applied with history, the portal sees Applied, not the values", async () => {
  reset();
  const { id } = await post();
  const out = await makerDetailsRequestAction(MAKER, { id, action: "apply" });
  assert.deepEqual(writes, [{ partner: "100", kind: "demat", values: { dp_id: "IN300214", bo_id: "1208160000123456", depository: "CDSL" }, by: "maker1" }]);
  assert.equal(out.status, "Applied");
  const last = out.history.at(-1);
  assert.deepEqual([last.action, last.by, last.note], ["Applied", "maker1", undefined]);
  assert.ok(last.at);
  const ready = await portalReadiness("7");
  assert.deepEqual(ready.demat.missing, []);
  assert.equal(ready.demat.request.status, "Applied");
  assert.equal(ready.demat.request.remark, "");
  // Acted on once only.
  await assert.rejects(makerDetailsRequestAction(MAKER, { id, action: "apply" }), { status: 409 });
  await assert.rejects(makerDetailsRequestAction(MAKER, { id, action: "decline", remark: "late" }), { status: 409 });
  // Every demat detail is held now: a new request has nothing to fill.
  await refused(() => post(), 409, /already held/);
});

test("maker apply: fields filled meanwhile still mark Applied, with a note; a SAP failure leaves it Requested", async () => {
  reset();
  const { id } = await post();
  Object.assign(T009[100], { dp_id: "IN300214", bo_id: "1208160000123456", depository: "NSDL" });
  const out = await makerDetailsRequestAction(MAKER, { id, action: "apply" });
  assert.equal(out.status, "Applied");
  assert.match(out.history.at(-1).note, /nothing was written/);
  assert.equal(T009[100].depository, "NSDL");

  reset();
  const second = await post();
  deps.completeDetails = async () => {
    throw Object.assign(new Error("SAP says no"), { status: 502 });
  };
  await assert.rejects(makerDetailsRequestAction(MAKER, { id: second.id, action: "apply" }), /SAP says no/);
  const kept = readRequests().requests.find((r) => r.id === second.id);
  assert.equal(kept.status, "Requested");
  assert.equal(kept.history.length, 1);
  useFake();
  assert.equal((await makerDetailsRequestAction(MAKER, { id: second.id, action: "apply" })).status, "Applied");
});

test("maker decline: a reason is required; Declined; the portal sees the reason and may ask again", async () => {
  reset();
  const { id } = await post();
  await assert.rejects(makerDetailsRequestAction(MAKER, { id, action: "decline", remark: "  " }), { status: 400 });
  assert.equal(readRequests().requests[0].status, "Requested");
  const out = await makerDetailsRequestAction(MAKER, { id, action: "decline", remark: "DP ID does not match the depository statement" });
  assert.equal(out.status, "Declined");
  assert.equal(out.remark, "DP ID does not match the depository statement");
  assert.equal(out.history.at(-1).action, "Declined");
  assert.deepEqual(writes, []);
  const ready = await portalReadiness("7");
  assert.deepEqual(ready.demat.request, { id, status: "Declined", requestedAt: out.requestedAt, remark: "DP ID does not match the depository statement" });
  // A declined request is not open: the customer may ask again, and the latest request is the one shown.
  const again = await post();
  assert.equal((await portalReadiness("7")).demat.request.id, again.id);
  await assert.rejects(makerDetailsRequestAction(MAKER, { id: "DU-NOPE0000", action: "apply" }), { status: 404 });
  await assert.rejects(makerDetailsRequestAction(MAKER, { id: again.id, action: "delete" }), { status: 400 });
});

test("permissions: only a maker acts; maker, checker and admin view; the status filter", async () => {
  reset();
  const a = await post();
  await post({ kind: "bank", values: BANK });
  await assert.rejects(makerDetailsRequestAction(CHECKER, { id: a.id, action: "apply" }), { status: 403 });
  await assert.rejects(makerDetailsRequestAction({ username: "o", role: "operations" }, { id: a.id, action: "decline", remark: "no" }), { status: 403 });
  assert.equal(readRequests().requests.find((r) => r.id === a.id).status, "Requested");
  await makerDetailsRequestAction({ username: "root", role: "admin" }, { id: a.id, action: "apply" });
  assert.equal(listDetailsRequests(CHECKER).length, 2);
  assert.deepEqual(listDetailsRequests(CHECKER, "Requested").map((r) => r.kind), ["bank"]);
  assert.deepEqual(listDetailsRequests(MAKER, "Applied").map((r) => r.id), [a.id]);
  assert.equal(listDetailsRequests({ role: "admin" }, "Declined").length, 0);
  assert.throws(() => listDetailsRequests({ role: "operations" }), { status: 403 });
  assert.throws(() => listDetailsRequests(MAKER, "Done"), { status: 400 });
  const row = listDetailsRequests(MAKER, "Requested")[0];
  assert.deepEqual(Object.keys(row).sort(), ["customerName", "history", "id", "kind", "partner", "portalId", "remark", "requestedAt", "status", "values"]);
  assert.equal(row.values.bank_account_no, "501001234567");
});

test("secrets: values are never logged and never in any answer to the portal", async () => {
  reset();
  T009[100] = { demat_id: "", dp_id: "", bo_id: "", depository: "" };
  const logged = [];
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(originals)) console[k] = (...a) => logged.push(a.join(" "));
  let created, bank, ready, declined;
  try {
    created = await post({ values: { demat_id: "IN30021412345678", dp_id: "IN300214" } });
    bank = await createDetailsRequest({ portalId: "11", kind: "bank", values: BANK });
    ready = await portalReadiness("7");
    ready.bank = (await portalReadiness("11")).bank;
    declined = await makerDetailsRequestAction(MAKER, { id: bank.id, action: "decline", remark: "Name differs" });
  } finally {
    Object.assign(console, originals);
  }
  const everything = JSON.stringify([created, bank, ready]);
  for (const secret of ["501001234567", "5010 0123 4567", "HDFC0001234", "Kestrel", "IN30021412345678", "IN300214"]) {
    assert.ok(!everything.includes(secret), `${secret} reached the portal's answer`);
    assert.ok(!logged.join("\n").includes(secret), `${secret} was logged`);
  }
  assert.equal(declined.status, "Declined");
  assert.ok(logged.some((l) => l.includes("PORTAL_DETAILS_REQUESTED")));
});

test("the API: readiness, create (201), the maker's list and action, as the routes call them", async () => {
  reset();
  const send = async (handler, { body, user, query = "" } = {}) => {
    const res = recorder();
    await handler({ req: Readable.from([Buffer.from(JSON.stringify(body ?? {}))]), res, url: new URL(`http://las/x${query}`), user });
    return { status: res.status, body: res.json() };
  };
  let r = await send(controller.getPortalReadiness, { query: "?portalId=7" });
  assert.equal(r.status, 200);
  assert.equal(r.body.demat.missing.length, 3);
  r = await send(controller.postPortalDetailsRequest, { body: { portalId: "7", kind: "demat", values: DEMAT } });
  assert.equal(r.status, 201);
  assert.deepEqual(Object.keys(r.body.request).sort(), ["id", "kind", "requestedAt", "status"]);
  const id = r.body.request.id;
  // A refusal is the customer's message as it is; a failure of the read is the plain 503, never its detail.
  await assert.rejects(send(controller.postPortalDetailsRequest, { body: { portalId: "7", kind: "demat", values: DEMAT } }), { status: 409 });
  const real = console.error;
  console.error = () => {};
  deps.readiness = async () => {
    throw new Error("SAP stack trace");
  };
  const err = await send(controller.getPortalReadiness, { query: "?portalId=7" }).then(() => null, (e) => e);
  console.error = real;
  assert.equal(err.status, 503);
  assert.equal(err.message, controller.READINESS_UNAVAILABLE);
  useFake();
  r = await send(controller.getPortalDetailsRequests, { user: CHECKER, query: "?status=Requested" });
  assert.deepEqual(r.body.requests.map((x) => x.id), [id]);
  await assert.rejects(send(controller.postPortalDetailsRequestAction, { user: CHECKER, body: { id, action: "apply" } }), { status: 403 });
  r = await send(controller.postPortalDetailsRequestAction, { user: MAKER, body: { id, action: "apply" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.request.status, "Applied");
  assert.equal(JSON.parse(readFileSync(process.env.CUSTOMER_DETAILS_REQUEST_STORE, "utf8")).requests.length, 1);
});

test("end to end on a stand-in T009: the portal's request writes nothing to SAP; the maker's Apply fills only the empty fields", async () => {
  reset();
  lasWeb.state.rows.push({ RequestID: "1000000701", BusinessPartner: "700000701", ClientName: "Kestrel", Pan: "AAKCK1234Q", status: "02", __v: 1, demat_id: "IN30021412345678", dp_id: "", bo_id: "", depository: "" });
  Object.assign(deps, { ...realDeps, findPartner: async () => "0700000701" });
  const before = lasWeb.state.posts.length + lasWeb.state.patches.length;
  const ready = await portalReadiness("7");
  assert.deepEqual(ready.demat.missing.map((m) => m.key), ["dp_id", "bo_id", "depository"]);
  const { id } = await post({ values: { ...DEMAT, demat_id: "OTHER000" } });
  assert.equal(lasWeb.state.posts.length + lasWeb.state.patches.length, before, "the portal's request wrote to SAP");
  const out = await makerDetailsRequestAction(MAKER, { id, action: "apply" });
  assert.equal(out.status, "Applied");
  const saved = lasWeb.state.rows.find((r) => r.RequestID === "1000000701");
  assert.deepEqual([saved.demat_id, saved.dp_id, saved.bo_id, saved.depository, saved.ChangedBy], ["IN30021412345678", "IN300214", "1208160000123456", "CDSL", "maker1"]);
  assert.deepEqual((await portalReadiness("7")).demat.missing, []);
  useFake();
});
