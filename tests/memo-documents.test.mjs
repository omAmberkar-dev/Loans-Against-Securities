import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { saveMemoDocument, saveMemoDocumentQuietly } from "../server/integrations/sap/memo-documents.mjs";
import { parseAgreementComments } from "../src/utils/sanctionAgreement.js";

/*
 * The approval memos as SAP documents: the Sanction Memo in T015 (type D01), the Drawdown Memo in T016 (type D02), both SAP's own types of
 * category C65. The SAP operations are fakes here; what is checked is which table, which type, once only, and that a failure never throws.
 */
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\n%%EOF");
const T015 = { key: "lasSanctionDoc", defaults: { Category: "C65", DocTypes: { dossier: "D03", offered: "D04", signed: "D05", memo: "D01" } } };
const T016 = { key: "lasDrawdownDoc", defaults: { Category: "C65", DocTypes: { memo: "D02" } } };
const base = { dms: { key: "lasDms" }, docTypes: false };

function fakes(rows = []) {
  const uploads = [];
  const lists = [];
  return {
    uploads,
    lists,
    list: async (services, cc, sr, set) => (lists.push({ cc, sr, set }), rows),
    upload: async (services, input, user) => (uploads.push({ input, user }), { docNumber: "5001" }),
  };
}
const quiet = async (fn) => {
  const e = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = e;
  }
};

test("a Sanction Memo is saved in T015 as type D01, with its type and hash in Comments", async () => {
  const f = fakes();
  const out = await saveMemoDocument({ kind: "sanction", companyCode: "1000", srNo: "0055", fileName: "Sanction_Memo.pdf", bytes: PDF, username: "checker1" }, { ...base, documents: T015, ...f });
  assert.deepEqual(out, { existing: false, docNumber: "5001" });
  const [{ input, user }] = f.uploads;
  assert.equal(user, "checker1");
  assert.equal(input.docType, "D01");
  assert.equal(input.set, undefined, "T015 is the default table");
  assert.equal(input.companyCode, "1000");
  assert.equal(input.srNo, "0055");
  const meta = parseAgreementComments(input.comments);
  assert.equal(meta.type, "D01");
  assert.match(meta.sha256, /^[0-9a-f]{64}$/);
});

test("a Drawdown Memo is saved in T016 (LasDrawdownDocument) as type D02", async () => {
  const f = fakes();
  await saveMemoDocument({ kind: "drawdown", companyCode: "1000", srNo: "20000008", fileName: "Drawdown_Memo.pdf", bytes: PDF, username: "checker1" }, { ...base, documents: T016, ...f });
  const [{ input }] = f.uploads;
  assert.equal(input.docType, "D02");
  assert.equal(input.set, "LasDrawdownDocument");
  assert.equal(input.table, "ZFS_LAS_WEB_T016");
  assert.deepEqual(f.lists[0], { cc: "1000", sr: "20000008", set: "LasDrawdownDocument" });
});

test("a replayed approval saves nothing new: a document of the memo's type is already there", async () => {
  const f = fakes([{ docType: "D01", docNumber: "4999" }]);
  const out = await saveMemoDocument({ kind: "sanction", companyCode: "1000", srNo: "0055", fileName: "m.pdf", bytes: PDF }, { ...base, documents: T015, ...f });
  assert.deepEqual(out, { existing: true, docNumber: "4999" });
  assert.equal(f.uploads.length, 0);
});

test("the agreement's own documents of the application (D03, D04, D05) are not the memo", async () => {
  const f = fakes([{ docType: "D03", docNumber: "1" }, { docType: "D04", docNumber: "2" }, { docType: "D05", docNumber: "3" }]);
  const out = await saveMemoDocument({ kind: "sanction", companyCode: "1000", srNo: "0055", fileName: "m.pdf", bytes: PDF }, { ...base, documents: T015, ...f });
  assert.equal(out.existing, false);
  assert.equal(f.uploads.length, 1);
});

test("a file that is not a PDF, an unset service or an unset type is refused before SAP is written", async () => {
  const f = fakes();
  await assert.rejects(() => saveMemoDocument({ kind: "sanction", companyCode: "1000", srNo: "1", fileName: "m.pdf", bytes: Buffer.from("nope") }, { ...base, documents: T015, ...f }), /not a PDF/);
  await assert.rejects(() => saveMemoDocument({ kind: "drawdown", companyCode: "1000", srNo: "1", fileName: "m.pdf", bytes: PDF }, { ...base, documents: false, ...f }), /not set up/);
  await assert.rejects(() => saveMemoDocument({ kind: "drawdown", companyCode: "1000", srNo: "1", fileName: "m.pdf", bytes: PDF }, { ...base, documents: { key: "x", defaults: {} }, ...f }), /DMS type is not configured/);
  assert.equal(f.uploads.length, 0);
});

test("the approval's call never throws: a SAP failure is returned and logged, MEMO_DOCS=off or no application skips it", async () => {
  const failing = { ...fakes(), upload: async () => { throw new Error("SAP refused"); } };
  const out = await quiet(() => saveMemoDocumentQuietly({ kind: "sanction", companyCode: "1000", srNo: "0055", fileName: "m.pdf", bytes: PDF }, { ...base, documents: T015, ...failing }));
  assert.deepEqual(out, { error: "SAP refused" });

  assert.deepEqual(await saveMemoDocumentQuietly({ kind: "sanction", companyCode: "1000", srNo: "", fileName: "m.pdf", bytes: PDF }, { ...base, documents: T015, ...fakes() }), { skipped: true });
  process.env.MEMO_DOCS = "off";
  try {
    const f = fakes();
    assert.deepEqual(await saveMemoDocumentQuietly({ kind: "sanction", companyCode: "1000", srNo: "0055", fileName: "m.pdf", bytes: PDF }, { ...base, documents: T015, ...f }), { skipped: true });
    assert.equal(f.uploads.length, 0);
  } finally {
    delete process.env.MEMO_DOCS;
  }
});

test("config/sap-services.json: T016 is registered with type D02 and T015 gained D01, its agreement types untouched", () => {
  const { services } = JSON.parse(readFileSync(new URL("../config/sap-services.json", import.meta.url), "utf8"));
  assert.deepEqual(services.lasDrawdownDoc.defaults, { Category: "C65", DocTypes: { memo: "D02" } });
  assert.match(services.lasDrawdownDoc.base, /zapi_fs_las_web_t016_o4/);
  assert.deepEqual(services.lasSanctionDoc.defaults.DocTypes, { dossier: "D03", offered: "D04", signed: "D05", memo: "D01" });
});
