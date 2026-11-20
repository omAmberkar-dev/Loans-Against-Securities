import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PORTAL_DOCUMENT_STORE = mkdtempSync(path.join(tmpdir(), "las-portal-held-")); // never data/ in tests
const { storeApplicationDocuments } = await import("../server/integrations/portal-customer.mjs");

/*
 * The portal's documents into SAP (human, 2026-11-20): the portal sends each file with the application, and
 * the checker's Approve stores it in DMS and links it in T017. A fake store stands in for SAP.
 */
const TYPES = [
  { code: "D01", label: "PAN card", max: 1 },
  { code: "D02", label: "Aadhaar card", max: 1 },
  { code: "D06", label: "Other supporting documents", max: 3 },
];
const file = (b) => Buffer.from(b).toString("base64");
function fakeStore(held = []) {
  const uploads = [];
  return {
    uploads,
    types: async () => ({ types: TYPES }),
    list: async () => [...held],
    upload: async (_s, input, username) => {
      uploads.push({ ...input, username });
      return { docType: input.docType, fileName: input.fileName };
    },
  };
}
const app = (documents) => ({ id: 7, documents });

test("each portal file is uploaded to its SAP type with the checker's name", async () => {
  const store = fakeStore();
  const r = await storeApplicationDocuments(app([{ id: "a", type: "PAN card", original_name: "pan.pdf", content_base64: file("PAN") }]), "1000000101", "chk", { store, services: {} });
  assert.deepEqual(r, { stored: 1, skipped: 0 });
  assert.deepEqual(store.uploads[0], { requestId: "1000000101", docType: "D01", fileName: "pan.pdf", size: 3, content: file("PAN"), username: "chk" });
});

test("a file already linked is skipped, so a repeated Approve stores nothing twice", async () => {
  const store = fakeStore([{ docType: "D01", fileName: "pan.pdf" }]);
  const r = await storeApplicationDocuments(app([{ type: "PAN card", original_name: "pan.pdf", content_base64: file("PAN") }]), "1", "chk", { store, services: {} });
  assert.deepEqual(r, { stored: 0, skipped: 1 });
  assert.equal(store.uploads.length, 0);
});

test("an unknown type or a missing file refuses, naming the document", async () => {
  const store = fakeStore();
  await assert.rejects(storeApplicationDocuments(app([{ type: "Passport", original_name: "p.pdf", content_base64: file("x") }]), "1", "chk", { store, services: {} }), /"p\.pdf".*Passport/);
  await assert.rejects(storeApplicationDocuments(app([{ type: "PAN card", original_name: "pan.pdf" }]), "1", "chk", { store, services: {} }), /did not send the file/);
});

test("an application without documents stores nothing and reads nothing from SAP", async () => {
  assert.deepEqual(await storeApplicationDocuments(app([]), "1", "chk", {}), { stored: 0, skipped: 0 });
});
