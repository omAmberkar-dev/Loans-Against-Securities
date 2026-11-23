import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

/*
 * The supporting documents on screen (pages/customers/CustomerDocuments.jsx): step 3 of Request
 * customer account shows one slot per SAP document type (DMS category C67), keeps the files in the
 * browser, and once the request is saved sends each change on its own (a failed file is reported
 * and kept for Retry, the others go through); a returned request's saved documents can be
 * replaced and removed; the customer record's Supporting Documents tab lists SAP's files with View
 * and Download, and a maker's Upload / Replace / Remove until the request is approved or rejected.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const bundle = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { BankStep } from "./pages/customers/vendorRequest/StepAddressBank.jsx";
      import { useVendorForm } from "./pages/customers/vendorRequest/useVendorForm.js";
      import { useIdentityChecks } from "./pages/customers/vendorRequest/useIdentityChecks.js";
      import { applyDocumentChanges, useDocumentDraft } from "./pages/customers/CustomerDocuments.jsx";
      import { CustomerRequestDialog } from "./pages/customers/CustomerRequestDialog.jsx";
      function Step() {
        const form = useVendorForm();
        const docs = useDocumentDraft(window.TEST_REQUEST || "");
        window.TEST_DOCS = docs;
        const ids = useIdentityChecks(form);
        return <BankStep form={form} ids={ids} docs={docs} />;
      }
      window.applyDocumentChanges = applyDocumentChanges;
      const { dialog, canChangeDocuments } = window.TEST_PROPS || {};
      createRoot(document.getElementById("root")).render(
        dialog ? <CustomerRequestDialog request={dialog} canChangeDocuments={canChangeDocuments} onClose={() => {}} /> : <Step />
      );`,
    resolveDir: SRC,
    loader: "jsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const TYPES = [
  ["D01", "PAN card", true], ["D02", "Aadhaar card"], ["D03", "GST registration certificate"], ["D04", "Bank account proof"],
  ["D05", "CIN / certificate of incorporation"], ["D06", "Other supporting documents"],
].map(([code, label, required = false]) => ({ code, label, hint: "", required, max: code === "D06" ? 3 : 1 }));
const saved = (docNumber, docType, fileName, extra = {}) => ({ requestId: "CR00000009", docNumber, docVersion: "00", category: "C67", docType, fileName, mimeType: "application/pdf", size: 2048, ...extra });

async function open({ request = "", records = [], props, failing = [] } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const calls = [];
  let next = 10000004100;
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, headers: new dom.window.Headers(), json: async () => data });
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, body });
    if (url === "/api/customer-documents/types") return ok({ category: "C67", types: TYPES });
    if (url.startsWith("/api/customer-documents?")) return ok({ records });
    if (url.startsWith("/api/customer-documents/content")) return { ok: true, status: 200, blob: async () => new dom.window.Blob(["%PDF"], { type: "application/pdf" }) };
    if (body && failing.includes(body.fileName)) return ok({ error: "SAP could not be reached, so the document could not be saved." }, 503);
    if (url === "/api/customer-documents/upload") return ok({ ok: true, record: saved(String(next++), body.docType, body.fileName, { requestId: body.requestId }) }, 201);
    if (url === "/api/customer-documents/replace") return ok({ ok: true, record: saved(body.docNumber, "D01", body.fileName, { docVersion: "01" }) });
    if (url === "/api/customer-documents/remove") return ok({ ok: true, removed: true });
    return ok({});
  };
  dom.window.URL.createObjectURL = () => "blob:test";
  dom.window.URL.revokeObjectURL = () => {};
  // View opens a blank tab inside the click, then sends it to the file: the file's address is what is opened.
  dom.window.open = () => ({ close() {}, location: { set href(u) { calls.push({ opened: u }); } } });
  dom.window.confirm = () => true;
  dom.window.TEST_REQUEST = request;
  dom.window.TEST_PROPS = props;
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what) => {
    for (let i = 0; i < 200; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  };
  const slot = (code) => doc.querySelector(`.vr-doc[data-type="${code}"]`);
  const pick = (input, ...names) => {
    const files = names.map((n) => new dom.window.File([n.endsWith(".pdf") ? "%PDF-1.4 " + n : "x"], n, { type: "application/pdf" }));
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text || b.getAttribute("aria-label") === text);
  return { dom, doc, calls, until, slot, pick, button, writes: () => calls.filter((c) => c.body && /upload|replace|remove/.test(c.url)).map((c) => `${c.url.split("/").pop()} ${c.body.docType || c.body.docNumber} ${c.body.fileName || ""}`.trim()) };
}

test("step 3: one slot per SAP type; files stay in the browser, then each goes to SAP on its own and a failed one is kept for Retry", async () => {
  const a = await open({ failing: ["other-2.pdf"] });
  await a.until(() => a.slot("D06"), "the six slots");
  // A mandatory type is marked * (human, 2026-11-11: PAN card and Aadhaar card; here SAP's D01).
  assert.deepEqual([...a.doc.querySelectorAll(".vr-doc > b")].map((b) => b.textContent), TYPES.map((t) => t.label + (t.required ? " *" : "")));
  assert.match(a.slot("D06").textContent, /Up to 3 files/);
  assert.match(a.doc.body.textContent, /Those marked \* are mandatory; the rest are optional/);
  // Nothing is sent while files are picked.
  a.pick(a.slot("D01").querySelector("input[type=file]"), "pan.pdf");
  a.pick(a.slot("D06").querySelector("input[type=file]"), "other-1.pdf", "other-2.pdf");
  a.pick(a.slot("D02").querySelector("input[type=file]"), "virus.exe");
  await a.until(() => a.slot("D02").querySelector("[role=alert]"), "the refused file");
  assert.match(a.slot("D02").textContent, /only PDF, JPG or PNG/);
  await a.until(() => a.slot("D06").querySelectorAll("li").length === 2, "two other documents");
  assert.match(a.slot("D01").textContent, /pan\.pdf/);
  assert.deepEqual(a.writes(), []);

  // The request is saved (CR00000001): each file is uploaded, one call each, with its content.
  const docs = a.dom.window.TEST_DOCS;
  // Results come from the page's realm: compared as plain JSON.
  const first = await a.dom.window.applyDocumentChanges("CR00000001", docs.documents, docs.types);
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(a.writes(), ["upload D01 pan.pdf", "upload D06 other-1.pdf", "upload D06 other-2.pdf"]);
  const sent = a.calls.find((c) => c.body?.fileName === "pan.pdf").body;
  assert.equal(sent.requestId, "CR00000001");
  assert.equal(Buffer.from(sent.content, "base64").toString(), "%PDF-1.4 pan.pdf");
  assert.equal(sent.size, "%PDF-1.4 pan.pdf".length);
  assert.deepEqual(plain(first.done.map((d) => d.fileName)), ["pan.pdf", "other-1.pdf"]);
  assert.deepEqual(plain(first.failed.map((f) => [f.label, f.fileName, f.change])), [["Other supporting documents", "other-2.pdf", "upload"]]);
  assert.match(first.failed[0].reason, /could not be reached/);
  // Retry sends only what failed.
  const before = a.writes().length;
  await a.dom.window.applyDocumentChanges("CR00000001", first.documents, docs.types);
  assert.deepEqual(a.writes().slice(before), ["upload D06 other-2.pdf"]);
  a.dom.window.close();
});

test("a returned request's saved documents load into step 3; replace and remove go to SAP after Reapply, removals first", async () => {
  const records = [saved("10000004001", "D01", "old-pan.pdf"), saved("10000004002", "D06", "statement.pdf")];
  const a = await open({ request: "CR00000009", records });
  await a.until(() => /old-pan\.pdf/.test(a.slot("D01")?.textContent || ""), "the saved PAN card");
  assert.match(a.slot("D01").textContent, /In SAP/);
  a.pick(a.slot("D01").querySelector("input[type=file]"), "new-pan.pdf");
  await a.until(() => /Replaces old-pan\.pdf/.test(a.slot("D01").textContent), "the replacement");
  a.button(a.slot("D06"), "Remove statement.pdf").click();
  await a.until(() => /Removed when sent/.test(a.slot("D06").textContent), "the removal");
  // Undo, then remove again: the maker can change their mind until Reapply.
  a.button(a.slot("D06"), "Undo").click();
  await a.until(() => /In SAP/.test(a.slot("D06").textContent), "undone");
  a.button(a.slot("D06"), "Remove statement.pdf").click();
  await a.until(() => /Removed when sent/.test(a.slot("D06").textContent), "removed again");
  assert.deepEqual(a.writes(), []);
  const docs = a.dom.window.TEST_DOCS;
  const out = await a.dom.window.applyDocumentChanges("CR00000009", docs.documents, docs.types);
  assert.deepEqual(a.writes(), ["remove 10000004002", "replace 10000004001 new-pan.pdf"]);
  assert.equal(out.failed.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(Object.keys(out.documents))), ["D01"]);
  assert.equal(out.documents.D01[0].saved.docVersion, "01");
  a.dom.window.close();
});

const REQUEST = { id: "CR00000009", name: "Acme Industries", status: "Pending", phone: "", values: {}, documents: {}, history: [] };
const tab = async (a) => {
  // The documents are a section of the record, not a tab (2026-10-29).
  await a.until(() => /Supporting Documents/.test(a.doc.body.textContent), "the dialog");
  await a.until(() => a.doc.querySelector(".cq-doc"), "the documents");
};

test("customer record: SAP's files with View and Download; a maker uploads, replaces and removes", async () => {
  const records = [saved("10000004001", "D01", "pan.pdf"), saved("10000004002", "D06", "statement.pdf")];
  const a = await open({ records, props: { dialog: REQUEST, canChangeDocuments: true } });
  await tab(a);
  const pan = a.doc.querySelector('.cq-doc[data-type="D01"]');
  assert.match(pan.textContent, /PAN card/);
  assert.match(pan.textContent, /pan\.pdf/);
  // Only the files the request has are listed: no line for a type without one.
  assert.equal(a.doc.querySelector('.cq-doc[data-type="D02"]'), null);
  assert.equal(a.doc.querySelectorAll(".cq-doc").length, 2);
  a.button(pan, "View").click();
  await a.until(() => a.calls.some((c) => c.opened), "the inline view");
  assert.ok(a.calls.some((c) => /content\?requestId=CR00000009&docNumber=10000004001&disposition=inline/.test(c.url || "")));
  a.button(pan, "Download").click();
  await a.until(() => a.calls.some((c) => /disposition=attachment/.test(c.url || "")), "the download");
  // D01 holds its one file: Replace, and no chip to add one; D06 has room for more; D02 can be uploaded.
  const chip = (code) => a.doc.querySelector(`.cq-doc-chip[data-type="${code}"]`);
  assert.ok(a.button(pan, "Replace") && !chip("D01"));
  assert.ok(chip("D06"));
  chip("D02").click();
  a.pick(a.doc.querySelector(".cq-docs input[type=file]"), "aadhaar.pdf");
  await a.until(() => a.writes().length === 1, "the upload");
  a.button(a.doc.querySelector('.cq-doc[data-type="D06"]'), "Remove").click();
  await a.until(() => a.writes().length === 2, "the removal");
  assert.deepEqual(a.writes(), ["upload D02 aadhaar.pdf", "remove 10000004002"]);
  a.dom.window.close();
});

test("customer record: a checker, and everyone once approved or rejected, only views and downloads", async () => {
  const records = [saved("10000004001", "D01", "pan.pdf")];
  for (const [request, canChangeDocuments, lockedNote] of [
    [REQUEST, false, false],
    [{ ...REQUEST, status: "Approved", sapCustomer: "1000777" }, true, true],
    [{ ...REQUEST, status: "Rejected" }, true, true],
  ]) {
    const a = await open({ records, props: { dialog: request, canChangeDocuments } });
    await tab(a);
    const docs = a.doc.querySelector(".cq-docs");
    assert.ok(a.button(docs, "View") && a.button(docs, "Download"));
    for (const text of ["Replace", "Remove"]) assert.equal(a.button(docs, text), undefined, `${request.status}: no ${text}`);
    assert.equal(docs.querySelector(".cq-doc-chip"), null, `${request.status}: nothing to add`);
    assert.equal(/locked once the customer request is approved or rejected/.test(docs.textContent), lockedNote);
    a.dom.window.close();
  }
});
