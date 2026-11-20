import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeCustomerDocs } from "./helpers/fake-customer-docs.mjs";

/*
 * The portal's document push (controllers/portal-application-documents.controller.mjs, workspace/portal-document-store.mjs),
 * through the real request pipeline (server/app.mjs): PUT /api/customer-portal/portal-applications/{id}/documents with the
 * portal's key stores, keeps and removes the application's files as one full set; a held file opens for the maker; and the
 * checker's Approve (storeApplicationDocuments) stores the held files in DMS and T017, then empties the store. A failed
 * store leaves them for the retry. Stand-in SAP services only; the store is a temporary directory, never data/.
 */
const KEY = "test-push-key";
const root = mkdtempSync(path.join(tmpdir(), "las-portal-held-"));
process.env.PORTAL_DOCUMENT_STORE = root;
process.env.PORTAL_JOURNEY_KEY = KEY;

const docs = await startFakeCustomerDocs();
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-push-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_PORTAL_PUSH_PASSWORD = "secret";
const entry = (base) => ({ kind: "odata", auth: "sap", client: "100", tlsVerify: false, timeoutMs: 2000, base });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { sap: { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_PORTAL_PUSH_PASSWORD" } },
    services: {
      lasCustomerDoc: entry(`${docs.base}/links`),
      lasDms: entry(`${docs.base}/dms`),
      lasDocTypes: { ...entry(`${docs.base}/types`), defaults: { CustomerCategory: "C67" } },
      lasWeb: entry(`${docs.base}/lasweb`),
    },
  }),
);
const { handleRequest } = await import("../server/app.mjs");
const { findRoute } = await import("../server/routes/index.mjs");
const { getDocument } = await import("../server/integrations/portal.mjs");
const { storeApplicationDocuments } = await import("../server/integrations/portal-customer.mjs");
const { readHeld } = await import("../server/workspace/portal-document-store.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
test.after(() => {
  las.close();
  docs.close();
});

const PDF = Buffer.from("%PDF-1.4\n% PAN\n%%EOF\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const doc = (id, type, name, bytes, extra = {}) => ({ id, type, doc_type: "", original_name: name, size: bytes.length, content_base64: bytes.toString("base64"), ...extra });
const put = (id, body, key = KEY) =>
  fetch(`http://127.0.0.1:${las.address().port}/api/customer-portal/portal-applications/${id}/documents`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...(key ? { "X-Portal-Key": key } : {}) },
    body: JSON.stringify(body),
  });
const sapFiles = () => [...docs.state.links.values()].map((l) => `${l.DocType}:${l.FileName}`).sort();

test("the route is PUT only and takes the portal's key instead of a session", () => {
  const route = findRoute("PUT", "/api/customer-portal/portal-applications/7/documents");
  assert.ok(route?.portalKey && !route.public);
  assert.equal(findRoute("GET", "/api/customer-portal/portal-applications/7/documents"), undefined);
});

test("a push stores, keeps and removes as one full set, and a repeat changes nothing", async () => {
  const pan = doc("a", "PAN card", "pan.pdf", PDF);
  const board = doc("b", "Other supporting documents", "board.png", PNG);
  let r = await put(7, { round: 1, documents: [pan, board] });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { stored: 2, kept: 0, removed: 0 });
  assert.deepEqual(readHeld(7).documents.map((d) => d.id), ["a", "b"]);

  // Idempotent: the same push again leaves the same two files.
  r = await put(7, { round: 1, documents: [pan, board] });
  assert.deepEqual(await r.json(), { stored: 2, kept: 0, removed: 0 });
  assert.equal(readdirSync(path.join(root, "7")).filter((n) => n.endsWith(".bin")).length, 2);

  // "a" without its bytes is kept, "b" is not listed so it goes, "c" is new.
  const { content_base64, ...pan_only } = pan;
  r = await put(7, { round: 2, documents: [pan_only, doc("c", "Aadhaar card", "aadhaar.png", PNG)] });
  assert.deepEqual(await r.json(), { stored: 1, kept: 1, removed: 1 });
  assert.deepEqual(readHeld(7).documents.map((d) => d.id), ["a", "c"]);
  assert.equal(readHeld(7).round, 2);
  assert.equal(readdirSync(path.join(root, "7")).filter((n) => n.endsWith(".bin")).length, 2, "the removed file's bytes are deleted");
});

test("a wrong key, a bad body and an oversize file are refused, and nothing is written", async () => {
  assert.equal((await put(8, { round: 1, documents: [] }, "wrong")).status, 401);
  assert.equal((await put(8, { round: 1, documents: [] }, null)).status, 401);
  const refused = async (body, status) => assert.equal((await put(8, body)).status, status, JSON.stringify(body).slice(0, 80));
  await refused({ documents: [] }, 400); // no round
  await refused({ round: 1 }, 400); // no list
  await refused({ round: 1, documents: Array.from({ length: 17 }, (_, i) => doc(`d${i}`, "PAN card", `p${i}.pdf`, PDF)) }, 400); // too many
  await refused({ round: 1, documents: [doc("a", "PAN card", "pan.exe", PDF)] }, 400); // not PDF/JPG/PNG
  await refused({ round: 1, documents: [doc("a", "PAN card", "pan.pdf", PDF, { size: 999 })] }, 400); // size is not the decoded length
  await refused({ round: 1, documents: [doc("a", "PAN card", "pan.pdf", PDF), doc("a", "PAN card", "again.pdf", PDF)] }, 400); // id twice
  await refused({ round: 1, documents: [{ id: "n", type: "PAN card", original_name: "pan.pdf", size: 5 }] }, 400); // no file, none held
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
  await refused({ round: 1, documents: [doc("big", "PAN card", "big.pdf", big)] }, 413);
  assert.equal(existsSync(path.join(root, "8", "index.json")), false);
  assert.equal((await put("abc", { round: 1, documents: [] })).status, 404);
});

test("a file held from a push opens for the maker, without asking the portal", async () => {
  await put(9, { round: 1, documents: [doc("held-1", "PAN card", "pan.pdf", PDF)] });
  const f = await getDocument(9, "held-1");
  assert.equal(f.contentType, "application/pdf");
  assert.deepEqual(f.bytes, PDF);
});

test("the approve stores the held files in DMS and T017, then empties the store; a repeat stores nothing twice", async () => {
  await put(10, { round: 1, documents: [doc("a", "PAN card", "pan.pdf", PDF), doc("b", "Other supporting documents", "board.png", PNG)] });
  const app = { id: 10, documents: [{ id: "a", type: "PAN card", original_name: "pan.pdf", size: PDF.length }, { id: "b", type: "Other supporting documents", original_name: "board.png", size: PNG.length }] };
  const r = await storeApplicationDocuments(app, "CRPORT0010", "checker");
  assert.deepEqual(r, { stored: 2, skipped: 0 });
  assert.ok(sapFiles().includes("D01:pan.pdf") && sapFiles().includes("D06:board.png"));
  assert.equal(existsSync(path.join(root, "10")), false, "the held copies are deleted once SAP has them");
  // The portal pushes the same files again (a repeated Approve): they are linked already.
  await put(10, { round: 1, documents: [doc("a", "PAN card", "pan.pdf", PDF)] });
  const again = await storeApplicationDocuments({ id: 10, documents: [{ id: "a", type: "PAN card", original_name: "pan.pdf" }] }, "CRPORT0010", "checker");
  assert.deepEqual(again, { stored: 0, skipped: 1 });
  assert.equal(existsSync(path.join(root, "10")), false);
});

test("a failed store leaves the held files for the retry", async () => {
  await put(11, { round: 1, documents: [doc("a", "PAN card", "pan.pdf", PDF)] });
  const app = { id: 11, documents: [{ id: "a", type: "PAN card", original_name: "pan.pdf" }] };
  docs.state.fail.upload = "DMS is down";
  await assert.rejects(storeApplicationDocuments(app, "CRPORT0011", "checker"), /DMS is down/);
  assert.deepEqual(readHeld(11).documents.map((d) => d.id), ["a"]);
  delete docs.state.fail.upload;
  assert.deepEqual(await storeApplicationDocuments(app, "CRPORT0011", "checker"), { stored: 1, skipped: 0 });
  assert.equal(existsSync(path.join(root, "11")), false);
});

test("without a held copy the approve still takes the files the application carries", async () => {
  const app = { id: 12, documents: [doc("x", "PAN card", "carried.pdf", PDF)] };
  assert.deepEqual(await storeApplicationDocuments(app, "CRPORT0012", "checker"), { stored: 1, skipped: 0 });
  assert.ok(sapFiles().includes("D01:carried.pdf"));
});
