import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { startFakeCustomerDocs } from "./helpers/fake-customer-docs.mjs";

/*
 * A portal customer's own KYC / onboarding documents held in SAP DMS
 * (controllers/customer-portal-documents.controller.mjs, integrations/portal-documents.mjs), through the
 * real request pipeline (server/app.mjs) against stand-in SAP services: the business partner by
 * PORTAL-<id> (fake-sap), the T009 requests carrying it (LasWebTP), and the T017 links and DMS files
 * (fake-customer-docs). The portal's key is required instead of a session; only documents linked to
 * the customer's own requests are listed or served; no SAP user or SAP error text reaches the portal;
 * nothing is written to SAP.
 */
const KEY = "test-documents-key";
let requestsFailure = null; // { status, body } LasWebTP answers instead of its rows

/* Portal 84 is partner 100440 (request CRPORT0084); 85 is 100500 (CRPORT0085); 86 is 100600 with no T009 row. */
const T009 = [
  { RequestID: "CRPORT0084", BusinessPartner: "100440", status: "02" },
  { RequestID: "CRPORT0085", BusinessPartner: "100500", status: "02" },
];
const sap = await startFakeSap({
  existing: [
    { BusinessPartner: "100440", BusinessPartnerIDByExtSystem: "PORTAL-84" },
    { BusinessPartner: "100500", BusinessPartnerIDByExtSystem: "PORTAL-85" },
    { BusinessPartner: "100600", BusinessPartnerIDByExtSystem: "PORTAL-86" },
  ],
  sets: {
    LasWebTP: (url) => {
      if (requestsFailure) return requestsFailure;
      const bp = (url.searchParams.get("$filter") || "").match(/BusinessPartner eq '(.*)'/)?.[1];
      const value = T009.filter((r) => r.BusinessPartner === bp);
      return { status: 200, body: { value, "@odata.count": value.length } };
    },
  },
});

const docs = await startFakeCustomerDocs();
const PDF = Buffer.from("%PDF-1.4\n% PAN of portal 84\n%%EOF\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const sapB64 = (bytes) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
let version = 0;
function seed(requestId, docNumber, docType, description, fileName, mimeType, bytes, extra = {}) {
  docs.state.dms.set(docNumber, { versions: [{ FileName: fileName.toUpperCase(), MimeType: mimeType, Content: sapB64(bytes) }], flags: new Set() });
  docs.state.links.set(`${requestId}|${docNumber}`, {
    RequestID: requestId, DocNumber: docNumber, DocVersion: "00", DocCategory: "C67", DocType: docType, Description: description,
    FileName: fileName, MimeType: mimeType, FileSize: bytes.length, CreatedBy: "LAS_MAKER1", CreatedDate: "2026-11-02", CreatedTime: "10:00:00",
    ChangedBy: "", ChangedDate: "", ChangedTime: "", __v: ++version, ...extra,
  });
}
seed("CRPORT0084", "10000004006", "D06", "Other supporting documents", "board-resolution.png", "image/png", PNG);
seed("CRPORT0084", "10000004001", "D01", "PAN card", "pan.pdf", "application/pdf", PDF);
seed("CRPORT0085", "10000004002", "D01", "PAN card", "kestrel-pan.pdf", "application/pdf", PDF);
// A link written by something other than LAS, with a type a browser would run: never served inline.
seed("CRPORT0084", "10000004009", "D06", "Other supporting documents", "notes.html", "text/html", Buffer.from("<script>1</script>"));

const dir = mkdtempSync(path.join(tmpdir(), "las-portal-docs-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_PORTAL_DOCS_PASSWORD = "secret";
process.env.PORTAL_JOURNEY_KEY = KEY;
const entry = (base) => ({ kind: "odata", auth: "sap", client: "100", tlsVerify: false, timeoutMs: 2000, base });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { sap: { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_PORTAL_DOCS_PASSWORD" } },
    services: {
      bp: entry(`${sap.base}/bp`),
      lasWeb: entry(`${sap.base}/lasweb`),
      lasCustomerDoc: entry(`${docs.base}/links`),
      lasDms: entry(`${docs.base}/dms`),
      lasDocTypes: { ...entry(`${docs.base}/types`), defaults: { CustomerCategory: "C67" } },
    },
  }),
);
const { handleRequest } = await import("../server/app.mjs");
const { findRoute } = await import("../server/routes/index.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal`;
test.after(() => {
  las.close();
  sap.close();
  docs.close();
});

const call = (p, key = KEY) => fetch(`${base}${p}`, { headers: key ? { "X-Portal-Key": key } : {} });
const list = async (portalId) => (await call(`/kyc-documents?portalId=${portalId}`)).json();
const writes = () => docs.state.calls.filter((c) => !c.startsWith("GET "));

test("both routes are GET only, need the portal's key instead of a session, and do not shadow the loan PDFs", async () => {
  for (const p of ["/api/customer-portal/kyc-documents", "/api/customer-portal/kyc-documents/content"]) {
    const route = findRoute("GET", p);
    assert.ok(route?.portalKey && !route.public, p);
    assert.equal(findRoute("POST", p), undefined, `POST ${p}`);
  }
  assert.notEqual(findRoute("GET", "/api/customer-portal/documents/sanction/1000-11").handler, findRoute("GET", "/api/customer-portal/kyc-documents").handler);
  assert.equal((await call("/kyc-documents?portalId=84", null)).status, 401);
  assert.equal((await call("/kyc-documents?portalId=84", "wrong")).status, 401);
  assert.equal((await call("/kyc-documents/content?portalId=84&docNumber=10000004001", null)).status, 401);
  assert.equal((await call("/kyc-documents?portalId=abc")).status, 400);
});

test("the list is the customer's own documents, by type, in the customer's words", async () => {
  const body = await list(84);
  assert.equal(body.onboarded, true);
  assert.deepEqual(
    body.documents.map((d) => [d.id, d.docType, d.typeLabel, d.fileName, d.mimeType]),
    [
      ["10000004001", "D01", "PAN card", "pan.pdf", "application/pdf"],
      ["10000004006", "D06", "Other supporting documents", "board-resolution.png", "image/png"],
      ["10000004009", "D06", "Other supporting documents", "notes.html", "text/html"],
    ],
  );
  assert.deepEqual(
    { size: body.documents[0].size, version: body.documents[0].version, uploadedOn: body.documents[0].uploadedOn, heldBy: body.documents[0].heldBy },
    { size: PDF.length, version: "00", uploadedOn: "2026-11-02", heldBy: "LAS" },
  );
  const raw = JSON.stringify(body);
  // No SAP user, no other customer's file, no request id.
  assert.ok(!raw.includes("LAS_MAKER1") && !raw.toLowerCase().includes("las_maker1"));
  assert.ok(!raw.includes("kestrel") && !raw.includes("10000004002") && !raw.includes("CRPORT"));
});

test("a customer SAP does not know yet, or one without a T009 request, has no LAS documents", async () => {
  assert.deepEqual(await list(99), { onboarded: false, documents: [] });
  assert.deepEqual(await list(86), { onboarded: true, documents: [] });
});

test("a document streams only to its own customer, inline only when a browser shows it safely", async () => {
  const pdf = await call("/kyc-documents/content?portalId=84&docNumber=10000004001");
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("content-disposition"), /^inline; filename="pan.pdf"/);
  assert.equal(pdf.headers.get("cache-control"), "private, no-store");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), PDF);

  const png = await call("/kyc-documents/content?portalId=84&docNumber=0010000004006&disposition=attachment");
  assert.equal(png.status, 200);
  assert.match(png.headers.get("content-disposition"), /^attachment;/);
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), PNG);

  const html = await call("/kyc-documents/content?portalId=84&docNumber=10000004009");
  assert.equal(html.headers.get("content-type"), "application/octet-stream");
  assert.match(html.headers.get("content-disposition"), /^attachment;/);
  await html.arrayBuffer();

  // Another customer's file, a missing one, a malformed number and an unknown customer: all "not found".
  for (const q of ["portalId=85&docNumber=10000004001", "portalId=84&docNumber=10000004002", "portalId=84&docNumber=99999", "portalId=84&docNumber=12'or'1", "portalId=99&docNumber=10000004001", "portalId=84"]) {
    const r = await call(`/kyc-documents/content?${q}`);
    assert.equal(r.status, 404, q);
    assert.equal((await r.json()).error, "Document not found.");
  }
});

test("a SAP failure is a plain 503 for the portal, and nothing is ever written to SAP", async () => {
  requestsFailure = { status: 500, body: { error: { code: "X", message: "ABAP dump in ZFS_SD_LASWEB at line 42" } } };
  try {
    for (const p of ["/kyc-documents?portalId=84", "/kyc-documents/content?portalId=84&docNumber=10000004001"]) {
      const r = await call(p);
      assert.equal(r.status, 503, p);
      const text = await r.text();
      assert.match(text, /cannot be loaded right now/);
      assert.ok(!text.includes("ABAP") && !text.includes("ZFS_SD_LASWEB"), p);
    }
  } finally {
    requestsFailure = null;
  }
  assert.deepEqual(writes(), []);
  assert.equal(sap.state.writes, 0);
});
