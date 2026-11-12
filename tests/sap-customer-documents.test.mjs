import test from "node:test";
import assert from "node:assert/strict";
import { startFakeCustomerDocs } from "./helpers/fake-customer-docs.mjs";
import { customerDocuments as store, makeCustomerDocumentStore } from "../server/integrations/sap/customer-documents.mjs";
import { readCustomerDocumentTypes } from "../server/integrations/sap/document-types.mjs";

/*
 * A customer request's documents (integrations/sap/customer-documents.mjs) against a stateful fake
 * of the four SAP services (helpers/fake-customer-docs.mjs): the types from DMS category C67, a
 * file uploaded to DMS and linked in ZFS_LAS_WEB_T017, replaced as a new DMS version, read back
 * byte-exact and removed (link deleted, every version flagged), the compensation when SAP refuses
 * the link, and the 409 lock once the request is approved or rejected. No real system is used.
 */
const REQUEST = "CR1A2B3C4D";
const pdf = Buffer.from("%PDF-1.4\n% LAS customer documents\n%%EOF\n"); // 40 bytes: 40 % 3 = 1, so "==" of padding
const input = (extra = {}) => ({
  requestId: REQUEST, docType: "D01", fileName: "C:\\fakepath\\PAN Card.pdf", size: pdf.length, content: pdf.toString("base64"), ...extra,
});
async function withSap(requests, fn) {
  const fake = await startFakeCustomerDocs({ requests });
  try {
    await fn(fake, fake.services());
  } finally {
    await fake.close();
  }
}
const pending = { [REQUEST]: { status: "01" } };

test("types: SAP's category C67, by code, D06 taking 3 files and every other type 1", async () => {
  await withSap({}, async (_fake, services) => {
    const { category, types } = await readCustomerDocumentTypes(services.docTypes);
    assert.equal(category, "C67");
    assert.deepEqual(types.map((t) => [t.code, t.label, t.max]), [
      ["D01", "PAN card", 1], ["D02", "Aadhaar card", 1], ["D03", "GST registration certificate", 1],
      ["D04", "Bank account proof", 1], ["D05", "CIN / certificate of incorporation", 1], ["D06", "Other supporting documents", 3],
    ]);
    // Mandatory are the types MandatoryDocTypes names (human, 2026-11-11), not SAP's IsRequired.
    assert.deepEqual(types.map((t) => t.required), [false, false, false, false, false, false]);
    const configured = await readCustomerDocumentTypes({ ...services.docTypes, defaults: { ...services.docTypes.defaults, MandatoryDocTypes: ["D01", "D02"] } });
    assert.deepEqual(configured.types.filter((t) => t.required).map((t) => t.label), ["PAN card", "Aadhaar card"]);
    // No category configured: a 503 naming the setting.
    await assert.rejects(readCustomerDocumentTypes({ ...services.docTypes, defaults: {} }), (e) => e.status === 503 && /CustomerCategory/.test(e.message));
  });
});

test("upload: DMS first with padded base64url and the type's name, then the T017 link stamped with the maker", async () => {
  await withSap(pending, async (fake, services) => {
    const doc = await store.upload(services, input(), "maker");
    const [number, dms] = [...fake.state.dms.entries()][0];
    assert.equal(dms.versions[0].MimeType, "application/pdf");
    assert.equal(dms.versions[0].Description, "PAN card");
    assert.ok(dms.versions[0].Content.endsWith("=") && !/[+/]/.test(dms.versions[0].Content));
    const link = fake.state.links.get(`${REQUEST}|${number}`);
    const { CreatedDate, CreatedTime, __v, ...rest } = link;
    assert.deepEqual(rest, {
      RequestID: REQUEST, DocNumber: number, DocVersion: "00", DocCategory: "C67", DocType: "D01", Description: "PAN card",
      FileName: "PAN Card.pdf", MimeType: "application/pdf", FileSize: pdf.length, Comments: "", CreatedBy: "maker",
    });
    assert.match(CreatedDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(CreatedTime, /^\d{2}:\d{2}:\d{2}$/);
    assert.deepEqual([doc.docNumber, doc.docType, doc.category, doc.fileName], [number, "D01", "C67", "PAN Card.pdf"]);
  });
});

test("upload: no more files of a type than it takes (409, before DMS); D06 takes three", async () => {
  await withSap(pending, async (fake, services) => {
    await store.upload(services, input(), "maker");
    await assert.rejects(store.upload(services, input({ fileName: "second.pdf" }), "maker"), (e) => e.status === 409 && /Replace it instead/.test(e.message));
    for (let i = 0; i < 3; i++) await store.upload(services, input({ docType: "D06", fileName: `other ${i}.pdf` }), "maker");
    await assert.rejects(store.upload(services, input({ docType: "D06", fileName: "fourth.pdf" }), "maker"), (e) => e.status === 409 && /3 files/.test(e.message));
    assert.equal(fake.state.dms.size, 4, "a refused file never reaches DMS");
  });
});

test("upload: a refused link flags the new DMS document for deletion and reports SAP's words", async () => {
  await withSap(pending, async (fake, services) => {
    fake.state.fail.link = "Entry already exists";
    await assert.rejects(store.upload(services, input(), "maker"), (e) => e.status === 502 && /Entry already exists/.test(e.message));
    const [dms] = [...fake.state.dms.values()];
    assert.deepEqual([...dms.flags], ["00"]);
    assert.equal(fake.state.links.size, 0);
    // If even the flag fails, the error says so.
    fake.state.fail.flag = "Document is locked";
    await assert.rejects(store.upload(services, input(), "maker"), /could not be flagged for deletion in DMS either: Document is locked/);
  });
});

test("list, content byte-exact, replace as a new version, remove flags every version", async () => {
  await withSap(pending, async (fake, services) => {
    const { docNumber } = await store.upload(services, input(), "maker");
    let rows = await store.list(services, REQUEST);
    assert.deepEqual(rows.map((r) => [r.docNumber, r.docVersion, r.docType, r.fileName, r.size, r.createdBy]), [[docNumber, "00", "D01", "PAN Card.pdf", pdf.length, "maker"]]);
    let file = await store.content(services, REQUEST, docNumber);
    assert.ok(file.bytes.equals(pdf));
    assert.equal(file.mimeType, "application/pdf");

    const next = Buffer.from("%PDF-1.4\n% replaced\n%%EOF\n");
    const replaced = await store.replace(services, input({ docNumber, fileName: "pan-v2.pdf", size: next.length, content: next.toString("base64") }), "maker");
    assert.deepEqual([replaced.docVersion, replaced.fileName, replaced.size], ["01", "pan-v2.pdf", next.length]);
    // The PATCH carried the row's ETag.
    assert.ok(fake.state.calls.some((c) => c.startsWith("PATCH /links/LasCustomerDocument(")));
    file = await store.content(services, REQUEST, docNumber);
    assert.ok(file.bytes.equals(next), "the link points at the new version");

    assert.deepEqual(await store.remove(services, REQUEST, docNumber), { removed: true });
    assert.deepEqual([...fake.state.dms.get(docNumber).flags].sort(), ["00", "01"]);
    rows = await store.list(services, REQUEST);
    assert.deepEqual(rows, []);
    await assert.rejects(store.content(services, REQUEST, docNumber), (e) => e.status === 404);
  });
});

test("replace: a refused PATCH flags the new version, the link keeps the old one", async () => {
  await withSap(pending, async (fake, services) => {
    const { docNumber } = await store.upload(services, input(), "maker");
    fake.state.fail.patch = "Changed meanwhile";
    await assert.rejects(store.replace(services, input({ docNumber }), "maker"), /Changed meanwhile/);
    assert.deepEqual([...fake.state.dms.get(docNumber).flags], ["01"]);
    assert.equal(fake.state.links.get(`${REQUEST}|${docNumber}`).DocVersion, "00");
  });
});

test("remove: a flag that fails after the link is gone is a warning, not an error", async () => {
  await withSap(pending, async (fake, services) => {
    const { docNumber } = await store.upload(services, input(), "maker");
    fake.state.fail.flag = "No authorization";
    const r = await store.remove(services, REQUEST, docNumber);
    assert.equal(r.removed, true);
    assert.match(r.warning, /did not set its DMS deletion flag \(version 00: No authorization\)/);
    assert.equal(fake.state.links.size, 0);
  });
});

test("writes are refused once the request is approved or rejected (409), and for an unknown request (404), before DMS", async () => {
  for (const row of [{ status: "02", BusinessPartner: "1000123" }, { status: "03" }, { status: "04", BusinessPartner: "1000123" }]) {
    await withSap({ [REQUEST]: row }, async (fake, services) => {
      await assert.rejects(store.upload(services, input(), "maker"), (e) => e.status === 409 && /locked/.test(e.message));
      await assert.rejects(store.remove(services, REQUEST, "10000004000"), (e) => e.status === 409);
      await assert.rejects(store.replace(services, input({ docNumber: "10000004000" }), "maker"), (e) => e.status === 409);
      assert.equal(fake.state.dms.size, 0);
    });
  }
  // A request returned for correction (04, no business partner) can still change its documents.
  await withSap({ [REQUEST]: { status: "04" } }, async (_fake, services) => {
    assert.equal((await store.upload(services, input(), "maker")).docType, "D01");
  });
  await withSap({}, async (fake, services) => {
    await assert.rejects(store.upload(services, input(), "maker"), (e) => e.status === 404);
    // A caller with its own check (the live test's throwaway id) writes without a T009 row.
    const free = makeCustomerDocumentStore({ assertWritable: async () => {} });
    assert.ok((await free.upload(services, input(), "maker")).docNumber);
    assert.equal(fake.state.links.size, 1);
  });
});

test("bad input is refused with 400 before SAP is called (no key injection, the form's file rules)", async () => {
  await withSap(pending, async (fake, services) => {
    const bad = [
      input({ requestId: "CR1' or '1" }),
      input({ requestId: "" }),
      input({ docType: "D99" }),
      input({ size: pdf.length + 1 }),
      input({ content: "", size: 0 }),
      input({ fileName: "page.html" }),
      input({ fileName: "big.pdf", size: 5 * 1024 * 1024 + 1 }),
      input({ content: "not base64!" }),
    ];
    for (const b of bad) await assert.rejects(store.upload(services, b, "maker"), (e) => e.status === 400, JSON.stringify(b).slice(0, 80));
    await assert.rejects(store.list(services, "CR1' or '1"), (e) => e.status === 400);
    await assert.rejects(store.content(services, REQUEST, "1' or '1"), (e) => e.status === 400);
    await assert.rejects(store.replace(services, input({ docNumber: "1' or '1" }), "maker"), (e) => e.status === 400);
    await assert.rejects(store.remove(services, REQUEST, "abc"), (e) => e.status === 400);
    assert.equal(fake.state.dms.size, 0);
    assert.equal(fake.state.links.size, 0);
  });
});
