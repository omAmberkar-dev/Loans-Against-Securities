import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeCustomerDocs } from "./helpers/fake-customer-docs.mjs";
import {
  getCustomerDocumentContent, getCustomerDocumentTypes, getCustomerDocuments, postCustomerDocumentRemove, postCustomerDocumentReplace,
  postCustomerDocumentUpload,
} from "../server/controllers/customer-document.controller.mjs";
import { findRoute } from "../server/routes/index.mjs";

/*
 * The customer document routes (controllers/customer-document.controller.mjs) over the registry
 * (config/sap-services.json's lasCustomerDoc, lasDms, lasDocTypes, lasWeb), pointed at the fake SAP:
 * any signed-in role reads, only a maker (customerCreate) writes (403), nothing is written once the
 * request is approved or rejected (409), and an upload body of a 5 MB file is accepted while every
 * other route keeps the 3 MB cap.
 */
const fake = await startFakeCustomerDocs({ requests: { CROPEN0001: { status: "01" }, CRDONE0001: { status: "02", BusinessPartner: "1000777" }, CRREJ00001: { status: "03" } } });
test.after(() => fake.close());
const dir = mkdtempSync(path.join(tmpdir(), "las-docs-"));
const entry = (p, extra = {}) => ({ kind: "odata", auth: "sap", client: "100", tlsVerify: false, timeoutMs: 5000, base: `${fake.base}/${p}`, ...extra });
writeFileSync(
  path.join(dir, "sap-services.json"),
  JSON.stringify({
    auth: { sap: { kind: "basic", user: "test", passwordEnv: "SAP_DOCS_TEST_PASSWORD" } },
    services: {
      lasCustomerDoc: entry("links"),
      lasDms: entry("dms"),
      lasDocTypes: entry("types", { defaults: { CustomerCategory: "C67" } }),
      lasWeb: entry("lasweb"),
    },
  }),
);
process.env.SAP_DOCS_TEST_PASSWORD = "secret";
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");

const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const reply = () => {
  const out = { headers: {} };
  return {
    res: {
      writeHead: (status, headers) => Object.assign(out, { status, headers }),
      setHeader() {},
      end: (b) => (out.body = Buffer.isBuffer(b) ? b : JSON.parse(b)),
    },
    out,
  };
};
const bodyReq = (json) => {
  const raw = Buffer.from(JSON.stringify(json));
  return {
    headers: { "content-type": "application/json" },
    [Symbol.asyncIterator]: async function* () {
      for (let i = 0; i < raw.length; i += 65536) yield raw.subarray(i, i + 65536);
    },
  };
};
const url = (p, q) => new URL(`http://localhost${p}?${new URLSearchParams(q)}`);
const pdf = Buffer.from("%PDF-1.4\n% route test\n%%EOF\n");
const upload = (requestId, extra = {}) => ({ requestId, docType: "D01", fileName: "pan.pdf", size: pdf.length, content: pdf.toString("base64"), ...extra });
const call = async (handler, args) => {
  const r = reply();
  await handler({ ...args, res: r.res });
  return r.out;
};

test("every route is registered behind a session", () => {
  for (const [method, p] of [["GET", "/api/customer-documents/types"], ["GET", "/api/customer-documents"], ["GET", "/api/customer-documents/content"], ["POST", "/api/customer-documents/upload"], ["POST", "/api/customer-documents/replace"], ["POST", "/api/customer-documents/remove"]]) {
    const route = findRoute(method, p);
    assert.ok(route && !route.public && !route.portalKey, `${method} ${p}`);
  }
});

test("a maker uploads, any role lists, views and downloads; only a maker replaces or removes (403)", async () => {
  const types = await call(getCustomerDocumentTypes, { url: url("/api/customer-documents/types", {}), user: checker });
  assert.deepEqual(types.body.types.map((t) => t.code), ["D01", "D02", "D03", "D04", "D05", "D06"]);

  await assert.rejects(call(postCustomerDocumentUpload, { req: bodyReq(upload("CROPEN0001")), user: checker }), (e) => e.status === 403 && /only a maker/.test(e.message));
  const created = await call(postCustomerDocumentUpload, { req: bodyReq(upload("CROPEN0001")), user: maker });
  assert.equal(created.status, 201);
  const { docNumber } = created.body.record;

  const listed = await call(getCustomerDocuments, { url: url("/api/customer-documents", { requestId: "CROPEN0001" }), user: checker });
  assert.deepEqual(listed.body.records.map((r) => [r.docNumber, r.docType, r.fileName]), [[docNumber, "D01", "pan.pdf"]]);

  const view = await call(getCustomerDocumentContent, { url: url("/api/customer-documents/content", { requestId: "CROPEN0001", docNumber, disposition: "inline" }), user: checker });
  assert.equal(view.headers["Content-Type"], "application/pdf");
  assert.match(view.headers["Content-Disposition"], /^inline; filename="pan.pdf"/);
  assert.ok(view.body.equals(pdf));
  const download = await call(getCustomerDocumentContent, { url: url("/api/customer-documents/content", { requestId: "CROPEN0001", docNumber, disposition: "attachment" }), user: checker });
  assert.equal(download.headers["Content-Type"], "application/octet-stream");
  assert.match(download.headers["Content-Disposition"], /^attachment;/);

  await assert.rejects(call(postCustomerDocumentReplace, { req: bodyReq({ ...upload("CROPEN0001"), docNumber }), user: checker }), (e) => e.status === 403);
  await assert.rejects(call(postCustomerDocumentRemove, { req: bodyReq({ requestId: "CROPEN0001", docNumber }), user: checker }), (e) => e.status === 403);
  const replaced = await call(postCustomerDocumentReplace, { req: bodyReq({ ...upload("CROPEN0001"), docNumber }), user: { username: "admin", role: "admin" } });
  assert.equal(replaced.body.record.docVersion, "01");
  const removed = await call(postCustomerDocumentRemove, { req: bodyReq({ requestId: "CROPEN0001", docNumber }), user: maker });
  assert.deepEqual(removed.body, { ok: true, removed: true });
});

test("an approved or rejected request's documents are locked (409); they stay readable", async () => {
  for (const id of ["CRDONE0001", "CRREJ00001"]) {
    await assert.rejects(call(postCustomerDocumentUpload, { req: bodyReq(upload(id)), user: maker }), (e) => e.status === 409 && /locked/.test(e.message));
    await assert.rejects(call(postCustomerDocumentRemove, { req: bodyReq({ requestId: id, docNumber: "10000004000" }), user: maker }), (e) => e.status === 409);
    const listed = await call(getCustomerDocuments, { url: url("/api/customer-documents", { requestId: id }), user: checker });
    assert.equal(listed.status, 200);
  }
  await assert.rejects(call(postCustomerDocumentUpload, { req: bodyReq(upload("CRNOTHERE1")), user: maker }), (e) => e.status === 404);
});

test("an upload of a 5 MB file fits its own body cap; more than that is refused (413)", async () => {
  const big = Buffer.alloc(5 * 1024 * 1024, 7);
  const created = await call(postCustomerDocumentUpload, { req: bodyReq(upload("CROPEN0001", { docType: "D06", fileName: "statement.pdf", size: big.length, content: big.toString("base64") })), user: maker });
  assert.equal(created.status, 201);
  assert.equal(created.body.record.size, big.length);
  const huge = Buffer.alloc(7 * 1024 * 1024, 7).toString("base64");
  await assert.rejects(call(postCustomerDocumentUpload, { req: bodyReq(upload("CROPEN0001", { content: huge })), user: maker }), (e) => e.status === 413);
  // The remove route keeps the ordinary 3 MB cap.
  await assert.rejects(call(postCustomerDocumentRemove, { req: bodyReq({ requestId: "CROPEN0001", padding: "x".repeat(4 * 1024 * 1024) }), user: maker }), (e) => e.status === 413);
});
