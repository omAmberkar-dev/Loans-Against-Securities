import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { recordInT009 } from "../server/integrations/portal-customer.mjs";

/*
 * Portal applications (server/controllers/portal.controller.mjs, integrations/portal.mjs)
 * against a stand-in for the Customer Onboarding portal's LAS API: every call carries the key
 * in X-LAS-Key, the queue and the acting role are the signed-in user's, `by` is their
 * username, the portal's refusals keep its message and status, a wrong key is a 503 that says
 * what to fix, and a document's bytes pass through. The checker's Approve creates the SAP
 * customer (a stand-in SAP gateway) before the portal approves: a SAP refusal approves
 * nothing, and an Approve repeated after the portal failed reuses the partner.
 */
process.env.PORTAL_DOCUMENT_STORE = mkdtempSync(path.join(tmpdir(), "las-portal-held-")); // never data/ in tests
const KEY = "test-portal-key";
const calls = [];
let answer = null; // (req, body) -> [status, data] overriding the default reply
let status = "01"; // application 7's portal status
const DETAILS = {
  vendor_legal_name: "Acme Industries Private Limited",
  vendor_type: "Private limited company",
  pan: "ABCDE1234F",
  email: "acme@example.com",
  contact_no: "+91 98765 43210",
  demat_id: "IN30012345678901",
  dp_id: "IN300123",
  bo_id: "IN30012345678901",
  depository: "NSDL",
  account_holder_name: "Acme Industries Private Limited",
  bank_name: "HDFC Bank",
  branch_name: "Bangalore",
  bank_account_no: "50100123456789",
  ifsc_code: "HDFC0001234",
  street: "12 MG Road",
  city: "Bangalore",
  region: "Karnataka",
  postal_code: "560001",
};

const portal = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const json = body ? JSON.parse(body) : undefined;
    calls.push({ method: req.method, url: req.url, key: req.headers["x-las-key"], body: json });
    const send = (status, data, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(type === "application/json" ? JSON.stringify(data) : data);
    };
    if (req.headers["x-las-key"] !== KEY) return send(401, { error: "Invalid or missing X-LAS-Key." });
    const custom = answer?.(req, json);
    if (custom) return send(...custom);
    const url = new URL(req.url, "http://portal");
    if (url.pathname === "/las/applications") return send(200, [{ id: 7, legal_name: "Acme", queue: url.searchParams.get("queue") }]);
    if (url.pathname === "/las/applications/7")
      return send(200, { id: 7, legal_name: "Acme", status, queue: status === "01" ? "checker" : null, details: DETAILS, documents: [] });
    if (url.pathname === "/las/return-reasons") return send(200, [{ reason_code: "PAN_MISMATCH", section: "KYC" }]);
    if (url.pathname === "/las/applications/7/actions") return send(200, { id: 7, status: "01" });
    if (url.pathname === "/las/applications/7/edit") return send(200, { id: 7, status: "Pending", queue: "maker", changed: Object.keys(json.values) });
    send(404, { error: "Application not found." });
  });
});
await new Promise((r) => portal.listen(0, "127.0.0.1", r));
process.env.PORTAL_API_URL = `http://127.0.0.1:${portal.address().port}/`;
process.env.PORTAL_LAS_KEY = KEY;
const sap = await startFakeSap();
/* T009 (LasWebTP): rows by RequestID; SAP numbers a new row, LAS then PATCHes its partner. */
const t009 = { rows: [], writes: [] };
const t009Sap = await startFakeSap({
  sets: {
    LasWebTP: (url) => {
      const filter = url.searchParams.get("$filter") || "";
      const bp = filter.match(/BusinessPartner eq '(\d+)'/)?.[1];
      const pan = filter.match(/Pan eq '(\w+)'/)?.[1];
      const email = filter.match(/Email eq '([^']*)'/)?.[1];
      const value = t009.rows.filter((r) => (bp ? r.BusinessPartner === bp : pan ? r.Pan === pan : email ? r.Email === email : true));
      return { status: 200, body: { value, "@odata.count": value.length } };
    },
  },
  respond: (payload, url, method) => {
    const path = decodeURIComponent(url.pathname);
    t009.writes.push({ method, path: path.split("/").pop(), payload });
    if (method === "POST") {
      const row = { ...payload, RequestID: String(1000000100 + t009.rows.length), "@odata.etag": 'W/"1"' };
      t009.rows.push(row);
      t009Sap.state.sets[`LasWebTP('${row.RequestID}')`] = () => ({ status: 200, body: row });
      return { status: 201, body: row };
    }
    const id = path.match(/LasWebTP\('(\d+)'\)/)[1];
    Object.assign(t009.rows.find((r) => r.RequestID === id), payload);
    return { status: 204, body: {} };
  },
});
/* The bank master (zfs_sd_bankmaster): every IFSC's bank key is there, so no key is created. */
const bankSap = await startFakeSap({
  sets: new Proxy({}, { get: (_, name) => (String(name).startsWith("BankMaster(") ? () => ({ status: 200, body: { BankInternalID: "key" } }) : undefined) }),
});
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: {
      bp: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: sap.base },
      bpSiAuth: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: sap.base },
      lasWeb: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: t009Sap.base },
      bankMaster: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: bankSap.base },
    },
  }),
);
const controller = await import("../server/controllers/portal.controller.mjs");
test.after(() => {
  portal.close();
  sap.close();
  t009Sap.close();
  bankSap.close();
});

const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const admin = { username: "admin", role: "admin" };

function res() {
  const out = { status: 0, headers: {}, chunks: [] };
  return Object.assign(out, {
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
    },
    end(data) {
      if (data) out.chunks.push(Buffer.from(data));
    },
    json() {
      return JSON.parse(Buffer.concat(out.chunks).toString());
    },
  });
}
const get = async (handler, user, query = "") => {
  const r = res();
  await controller[handler]({ res: r, url: new URL(`http://las/x?${query}`), user });
  return r;
};
const post = async (user, body) => {
  const r = res();
  await controller.postPortalAction({ req: Readable.from([Buffer.from(JSON.stringify(body))]), res: r, user });
  return r;
};

test("each role reads its own queue or every application, with the key on every call", async () => {
  calls.length = 0;
  assert.deepEqual((await get("getPortalApplications", maker, "queue=maker")).json()[0].queue, "maker");
  assert.deepEqual((await get("getPortalApplications", checker, "queue=checker")).json()[0].queue, "checker");
  assert.deepEqual((await get("getPortalApplications", admin, "queue=all")).json()[0].queue, "all");
  assert.ok(calls.every((c) => c.key === KEY));
  await assert.rejects(get("getPortalApplications", maker, "queue=checker"), { status: 403 });
  assert.deepEqual((await get("getPortalApplications", checker, "queue=all")).json()[0].queue, "all");
  await assert.rejects(get("getPortalApplications", { username: "ops", role: "operations" }, "queue=maker"), { status: 403 });
});

test("an action goes as the signed-in user's role, by their username", async () => {
  calls.length = 0;
  const r = await post(maker, { id: 7, role: "maker", action: "return", to: "customer", items: [{ field_key: "demat_id", remark: "Wrong" }], by: "someone-else" });
  assert.equal(r.status, 200);
  assert.deepEqual(calls[0].body, { role: "maker", action: "return", by: "maker", to: "customer", items: [{ field_key: "demat_id", remark: "Wrong" }] });
  await assert.rejects(post(maker, { id: 7, role: "checker", action: "approve" }), { status: 403 });
  await assert.rejects(post(checker, { id: "7/../8", role: "checker", action: "approve" }), { status: 400 });
});

test("the maker's edit goes to the portal as the maker, by their username, with the values; only a maker may edit", async () => {
  calls.length = 0;
  const r = res();
  await controller.postPortalEdit({ req: Readable.from([Buffer.from(JSON.stringify({ id: 7, values: { city: "Mysuru" }, by: "someone-else" }))]), res: r, user: maker });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json().changed, ["city"]);
  assert.deepEqual(calls[0].body, { by: "maker", values: { city: "Mysuru" } });
  assert.equal(calls[0].url, "/las/applications/7/edit");
  const refused = res();
  await assert.rejects(
    controller.postPortalEdit({ req: Readable.from([Buffer.from(JSON.stringify({ id: 7, values: { city: "Mysuru" } }))]), res: refused, user: checker }),
    { status: 403 },
  );
  await assert.rejects(
    controller.postPortalEdit({ req: Readable.from([Buffer.from(JSON.stringify({ id: 7, values: "city" }))]), res: res(), user: maker }),
    { status: 400 },
  );
});

test("a submit or an approval without the Demat and Bank details is refused before the portal or SAP is called", async () => {
  calls.length = 0;
  const ifsc = DETAILS.ifsc_code;
  delete DETAILS.ifsc_code;
  try {
    await assert.rejects(post(maker, { id: 7, role: "maker", action: "submit" }), (e) => e.status === 400 && /IFSC/.test(e.message));
    await assert.rejects(post(checker, { id: 7, role: "checker", action: "approve" }), (e) => e.status === 400 && /before approving it/.test(e.message));
    assert.equal(calls.filter((c) => c.url.endsWith("/actions")).length, 0, "the portal saw no action");
  } finally {
    DETAILS.ifsc_code = ifsc;
  }
});

test("the portal's refusal keeps its message and status", async () => {
  answer = (req) => req.method === "POST" && [409, { error: "The application is not with the checker (status Pending)." }];
  try {
    await assert.rejects(post(maker, { id: 7, role: "maker", action: "submit" }), {
      status: 409,
      message: "The application is not with the checker (status Pending).",
    });
  } finally {
    answer = null;
  }
});

test("a wrong key or an absent portal is a 503 that says what to fix", async () => {
  answer = () => [401, { error: "Invalid or missing X-LAS-Key." }];
  try {
    await assert.rejects(get("getPortalReturnReasons", maker), { status: 503, message: /PORTAL_LAS_KEY/ });
  } finally {
    answer = null;
  }
});

test("a document's file comes from the application the portal sent, never from blob storage", async (t) => {
  answer = (req) =>
    req.url === "/las/applications/7"
      ? [200, { id: 7, legal_name: "Acme", status, queue: "checker", details: DETAILS, documents: [{ id: "d1", type: "PAN card", original_name: "pan.pdf", size: 13, content_base64: Buffer.from("%PDF-1.4 test").toString("base64") }] }]
      : null;
  t.after(() => (answer = null));
  const r = await get("getPortalDocument", checker, "id=7&doc_id=d1");
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "application/pdf");
  assert.equal(Buffer.concat(r.chunks).toString(), "%PDF-1.4 test");
  assert.equal(calls.at(-1).url, "/las/applications/7");
  await assert.rejects(get("getPortalDocument", checker, "id=7&doc_id=nope"), { status: 404 });
  // The browser's application carries each document's details, not its bytes.
  const app = (await get("getPortalApplication", checker, "id=7")).json();
  assert.deepEqual(app.documents, [{ id: "d1", type: "PAN card", original_name: "pan.pdf", size: 13 }]);
});

test("the checker's Approve creates the SAP customer, then approves on the portal", async () => {
  sap.state.existing.length = 0;
  t009.rows.length = 0;
  t009.rows.push({
    RequestID: "1000000023",
    BusinessPartner: "700000700",
    Pan: "ZYXWV9876Q",
    Email: "acme@example.com",
    status: "01",
  });
  calls.length = 0;
  const r = await post(checker, { id: 7, role: "checker", action: "approve" });
  assert.equal(r.status, 200);
  const created = r.json();
  assert.match(created.sapCustomer, /^\d+$/);
  assert.equal(created.adopted, false);
  const bp = sap.state.posts.at(-1);
  assert.equal(bp.BusinessPartnerIDByExtSystem, "PORTAL-7");
  assert.equal(bp.OrganizationBPName1, "Acme Industries Private Limited");
  assert.equal(bp.to_BusinessPartnerAddress.results[0].to_MobilePhoneNumber.results[0].PhoneNumber, "9876543210");
  assert.deepEqual(calls.at(-1).body, { role: "checker", action: "approve", by: "checker" });
  // Kept in T009 as an approved customer request: its details, the partner, status 02, maker PORTAL.
  const row = t009.rows.find((r) => r.BusinessPartner === created.sapCustomer);
  assert.equal(created.t009RequestId, row.RequestID);
  assert.deepEqual([row.ClientName, row.Pan, row.status, row.CreatedBy, row.ChangedBy, row.MobileNo], ["Acme Industries Private Limited", "ABCDE1234F", "02", "PORTAL", "checker", "+919876543210"]);
  assert.deepEqual([row.demat_id, row.dp_id, row.bo_id, row.depository], [DETAILS.demat_id, DETAILS.dp_id, DETAILS.bo_id, DETAILS.depository]);
  const rowsBefore = t009.rows.length;

  // The portal refuses after SAP: the message names the partner, and Approve again reuses it.
  const posts = sap.state.posts.length;
  answer = (req) => req.method === "POST" && [500, { error: "Database is down." }];
  try {
    await assert.rejects(post(checker, { id: 7, role: "checker", action: "approve" }), { message: new RegExp(`SAP customer ${created.sapCustomer} was found.*Database is down`) });
  } finally {
    answer = null;
  }
  const again = (await post(checker, { id: 7, role: "checker", action: "approve" })).json();
  assert.equal(again.sapCustomer, created.sapCustomer);
  assert.equal(again.adopted, true);
  assert.equal(sap.state.posts.length, posts, "no second business partner");
  assert.equal(t009.rows.length, rowsBefore, "no second T009 row");
  assert.equal(again.t009RequestId, row.RequestID);
  assert.equal((await get("getPortalSapCustomer", maker, "id=7")).json().sapCustomer, created.sapCustomer);
});

test("a reused T009 customer row is completed with Demat details from the portal", async () => {
  t009.rows.length = 0;
  t009.writes.length = 0;
  const existing = {
    RequestID: "1000000023",
    BusinessPartner: "700000700",
    ClientName: "Acme",
    demat_id: "",
    dp_id: "",
    bo_id: "",
    depository: "",
    status: "02",
  };
  t009.rows.push(existing);
  t009Sap.state.sets["LasWebTP('1000000023')"] = () => ({ status: 200, body: existing });
  const result = await recordInT009({ id: 7, legal_name: "Acme", details: DETAILS }, "700000700", "checker");
  assert.deepEqual(result, { requestId: "1000000023", adopted: true });
  assert.deepEqual([existing.demat_id, existing.dp_id, existing.bo_id, existing.depository], [DETAILS.demat_id, DETAILS.dp_id, DETAILS.bo_id, DETAILS.depository]);
  assert.equal(t009.writes.length, 1);
  assert.equal(t009.writes[0].method, "PATCH");
  assert.equal(t009.writes[0].payload.demat_id, DETAILS.demat_id);
});

test("a SAP refusal approves nothing on the portal", async () => {
  sap.state.existing.length = 0;
  sap.state.failWith = "Tax number is invalid";
  calls.length = 0;
  try {
    await assert.rejects(post(checker, { id: 7, role: "checker", action: "approve" }), { message: /Tax number is invalid/ });
  } finally {
    sap.state.failWith = null;
  }
  assert.ok(!calls.some((c) => c.method === "POST"), "the portal was not asked to approve");
});

test("an application approved without a SAP customer gets one from Create SAP Customer, by a checker only", async () => {
  sap.state.existing.length = 0;
  t009.rows.length = 0;
  status = "active";
  try {
    assert.equal((await get("getPortalSapCustomer", checker, "id=7")).json().sapCustomer, null);
    const create = async (user) => {
      const r = res();
      await controller.postPortalSapCustomer({ req: Readable.from([Buffer.from(JSON.stringify({ id: 7 }))]), res: r, user });
      return r;
    };
    await assert.rejects(create(maker), { status: 403 });
    const made = (await create(checker)).json();
    assert.match(made.sapCustomer, /^\d+$/);
    assert.equal((await get("getPortalSapCustomer", checker, "id=7")).json().sapCustomer, made.sapCustomer);
    assert.equal(t009.rows.find((r) => r.RequestID === made.t009RequestId).BusinessPartner, made.sapCustomer);
  } finally {
    status = "01";
  }
});
