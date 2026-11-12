import test from "node:test";
import assert from "node:assert/strict";
import {
  base64Bytes, baseName, docNumberProblem, documentFileProblem, documentsLocked, maxFiles, mimeTypeOf, requestIdProblem, toSapBase64,
  mandatoryMessage, missingMandatory, typeLabel, viewMode,
} from "../server/services/customer-document-rules.mjs";
import { assertValidRequest } from "../server/services/vendor-request.mjs";
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";

/* The customer document rules (services/customer-document-rules.mjs), shared by the server and the form. */
const file = (bytes, extra = {}) => ({ fileName: "pan.pdf", size: bytes.length, content: bytes.toString("base64"), ...extra });

test("file rules: PDF/JPG/PNG up to 5 MB, the content's size must match what was sent", () => {
  const pdf = Buffer.from("%PDF-1.4 test");
  assert.equal(documentFileProblem(file(pdf)), "");
  assert.equal(documentFileProblem(file(pdf, { fileName: "C:\\fakepath\\scan.JPEG" })), "");
  assert.match(documentFileProblem(file(pdf, { fileName: "x.html" })), /only PDF, JPG or PNG/);
  assert.match(documentFileProblem(file(pdf, { size: 5 * 1024 * 1024 + 1 })), /5 MB or smaller/);
  assert.match(documentFileProblem(file(Buffer.alloc(0))), /empty/);
  assert.match(documentFileProblem(file(pdf, { size: pdf.length + 1 })), /size does not match/);
  assert.match(documentFileProblem(file(pdf, { content: "a+b" })), /could not be read/);
  assert.match(documentFileProblem(file(pdf, { fileName: "" })), /no file name/);
});

test("the stored MIME type comes from the extension; View is inline only for PDFs and images", () => {
  assert.deepEqual(["a.pdf", "a.PNG", "a.jpg", "a.jpeg", "a.svg"].map(mimeTypeOf), ["application/pdf", "image/png", "image/jpeg", "image/jpeg", ""]);
  assert.deepEqual(viewMode("inline", "application/pdf"), { inline: true, mimeType: "application/pdf" });
  assert.deepEqual(viewMode("attachment", "application/pdf"), { inline: false, mimeType: "application/octet-stream" });
  assert.deepEqual(viewMode("inline", "text/html"), { inline: false, mimeType: "application/octet-stream" });
});

test("base64 for SAP keeps its padding (L-707); names, ids and numbers are checked", () => {
  const b64 = Buffer.from([0xfb, 0xff]).toString("base64");
  assert.equal(toSapBase64(b64), "-_8=");
  assert.equal(base64Bytes(b64), 2);
  assert.equal(baseName("C:\\fakepath\\My File.pdf"), "My File.pdf");
  assert.equal(requestIdProblem("CR1A2B3C4D"), "");
  assert.equal(requestIdProblem("1000000009"), "");
  assert.notEqual(requestIdProblem("CR1'"), "");
  assert.notEqual(requestIdProblem("CR123456789"), "");
  assert.equal(docNumberProblem("10000004520"), "");
  assert.notEqual(docNumberProblem("1 or 1"), "");
});

test("D06 takes 3 files, every other type 1; a code SAP no longer lists shows as is", () => {
  assert.deepEqual(["D01", "D05", "D06"].map(maxFiles), [1, 1, 3]);
  assert.equal(typeLabel([{ code: "D01", label: "PAN card" }], "D01"), "PAN card");
  assert.equal(typeLabel([], "D09"), "D09");
});

test("documents lock once a request is approved (or reversed after approval) or rejected", () => {
  assert.equal(documentsLocked({ status: "Pending" }), false);
  assert.equal(documentsLocked({ status: "Reversed", sapCustomer: "" }), false);
  assert.equal(documentsLocked({ status: "Reversed", sapCustomer: "1000123" }), true);
  assert.equal(documentsLocked({ status: "Approved" }), true);
  assert.equal(documentsLocked({ status: "Rejected" }), true);
});

test("Send request still accepts named files keyed by SAP's type codes, within each type's count", () => {
  const values = {
    ...emptyRequest(),
    vendorLegalName: "Acme Industries Private Limited", vendorPhone: "9876543210", vendorEmail: "customer@acme.example",
    vendorType: "Organization", yearEstablished: "2014", registrationNumber: "U12345MH2014PTC12", cin: "U12345MH2014PTC123456", pan: "ABCDE1234F",
    registeredAddress1: "Plot 12, MIDC, Andheri East", registeredCity: "Mumbai", registeredState: "Maharashtra",
    registeredPostalCode: "400093", accountHolderName: "Acme", bankName: "HDFC Bank", branchName: "Andheri East",
    accountNumber: "123456789012", ifsc: "HDFC0001234", accurateDeclaration: true, termsDeclaration: true,
  };
  const named = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.pdf`, size: 10 }));
  assert.doesNotThrow(() => assertValidRequest({ values }));
  assert.doesNotThrow(() => assertValidRequest({ values, documents: { D01: named(1), D06: named(3) } }));
  assert.throws(() => assertValidRequest({ values, documents: { D01: named(2) } }), /at most 1 file/);
  assert.throws(() => assertValidRequest({ values, documents: { D06: named(4) } }), /at most 3 file/);
  assert.throws(() => assertValidRequest({ values, documents: { pan: named(1) } }), /Unknown document type: pan/);
  assert.throws(() => assertValidRequest({ values, documents: { D02: [{ name: "x.exe", size: 10 }] } }), /only PDF, JPG or PNG/);
});

test("PAN card and Aadhaar card are mandatory (human, 2026-11-11): the form names what is missing, the server refuses it", () => {
  const types = [
    { code: "D01", label: "PAN card", required: true },
    { code: "D02", label: "Aadhaar card", required: true },
    { code: "D06", label: "Other supporting documents", required: false },
  ];
  // The screen's draft: an entry marked for removal is no file.
  assert.deepEqual(missingMandatory(types, {}).map((t) => t.code), ["D01", "D02"]);
  assert.deepEqual(missingMandatory(types, { D01: [{ key: 1, file: {} }] }).map((t) => t.code), ["D02"]);
  assert.deepEqual(missingMandatory(types, { D01: [{ key: 1, saved: {}, remove: true }], D02: [{ key: 2, file: {} }] }).map((t) => t.code), ["D01"]);
  assert.deepEqual(missingMandatory(types, { D01: [{ key: 1, file: {} }], D02: [{ key: 2, saved: {} }] }), []);
  assert.equal(mandatoryMessage(types.slice(0, 2)), "Attach the PAN card and the Aadhaar card before sending the request: they are mandatory.");
  assert.equal(mandatoryMessage(types.slice(1, 2)), "Attach the Aadhaar card before sending the request: it is mandatory.");

  const values = {
    ...emptyRequest(),
    vendorLegalName: "Acme Industries Private Limited", vendorPhone: "9876543210", vendorEmail: "customer@acme.example",
    vendorType: "Organization", yearEstablished: "2014", registrationNumber: "U12345MH2014PTC12", cin: "U12345MH2014PTC123456", pan: "ABCDE1234F",
    registeredAddress1: "Plot 12, MIDC, Andheri East", registeredCity: "Mumbai", registeredState: "Maharashtra",
    registeredPostalCode: "400093", accountHolderName: "Acme", bankName: "HDFC Bank", branchName: "Andheri East",
    accountNumber: "123456789012", ifsc: "HDFC0001234", accurateDeclaration: true, termsDeclaration: true,
  };
  const one = [{ name: "f.pdf", size: 10 }];
  const required = ["D01", "D02"];
  assert.throws(() => assertValidRequest({ values }, { required }), (e) => e.status === 400 && /\(D01, D02\)/.test(e.message));
  assert.throws(() => assertValidRequest({ values, documents: { D01: one } }, { required }), /\(D02\)/);
  assert.throws(() => assertValidRequest({ values, documents: { D02: one } }, { required }), /\(D01\)/);
  assert.doesNotThrow(() => assertValidRequest({ values, documents: { D01: one, D02: one } }, { required }));
});
