import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * Customer onboarding → Details updates (the Demat / Bank details a portal customer asked LAS to add), in an in-memory
 * DOM with the LAS server's /api/portal/details-requests endpoints stubbed (as tests/portal-change-requests-ui.test.mjs):
 * the list reads status=all and shows the fields with their values; a maker's Apply sends { id, action: "apply" }, Decline
 * asks for a reason first; a checker reads the list and has no action. Not a visual check.
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const REQUESTS = [
  { id: "DU-AAAA0001", portalId: "7", partner: "700000701", customerName: "", kind: "demat", values: { dp_id: "IN300214", bo_id: "1208160000123456" }, status: "Requested", requestedAt: "2026-11-21T09:30:00.000Z", remark: "", history: [] },
  { id: "DU-AAAA0002", portalId: "8", partner: "700000702", customerName: "", kind: "bank", values: { bank_account_no: "501001234567", ifsc_code: "HDFC0001234" }, status: "Declined", requestedAt: "2026-11-20T09:30:00.000Z", remark: "Name differs", history: [{ at: "2026-11-20T10:00:00.000Z", by: "maker1", action: "Declined", note: "Name differs" }] },
];

async function open(role) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const state = seed();
  const calls = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(snapshot(state));
    if (url.startsWith("/api/portal/")) calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith("/api/portal/details-requests")) return ok({ requests: REQUESTS });
    if (url === "/api/portal/details-request-action") return ok({ ok: true, request: REQUESTS[0] });
    if (url.startsWith("/api/portal/applications?")) return ok([]);
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what) => {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 600));
  };
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  await until(() => button("Details updates"), "the Details updates tab");
  button("Details updates").click();
  await until(() => /Fields to Add/.test(doc.body.textContent) && /IN300214/.test(doc.body.textContent), "the list");
  return { dom, doc, calls, until, button };
}

test("the list shows what each customer asked to add, with its values", async (t) => {
  const ui = await open("maker");
  t.after(() => ui.dom.window.close());
  assert.ok(ui.calls.some((c) => c.url === "/api/portal/details-requests?status=all"));
  const text = ui.doc.body.textContent;
  assert.match(text, /Demat details/);
  assert.match(text, /DP ID: IN300214/);
  assert.match(text, /BO ID: 1208160000123456/);
  assert.match(text, /Bank account details/);
  assert.match(text, /Account No: 501001234567/);
  assert.match(text, /Declined/);
  assert.match(text, /maker1: Name differs/);
  // Apply and Decline only on the one waiting for the maker.
  assert.equal([...ui.doc.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Apply").length, 1);
});

test("the maker applies a request, and declines another only with a reason", async (t) => {
  const ui = await open("maker");
  t.after(() => ui.dom.window.close());
  ui.button("Apply").click();
  await ui.until(() => ui.calls.some((c) => c.url === "/api/portal/details-request-action"), "the action");
  assert.deepEqual(ui.calls.find((c) => c.url === "/api/portal/details-request-action").body, { id: "DU-AAAA0001", action: "apply" });
  await ui.until(() => /were saved to the customer's record/.test(ui.doc.body.textContent), "the notice");
  ui.button("Decline").click();
  await ui.until(() => ui.doc.querySelector("[role=dialog] textarea"), "the remark pop-up");
  const dialog = ui.doc.querySelector("[role=dialog]");
  dialog.querySelector("form").dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await ui.until(() => /Enter at least|Enter the remarks/.test(dialog.textContent), "the remark is required");
  assert.equal(ui.calls.filter((c) => c.url === "/api/portal/details-request-action").length, 1);
  const box = dialog.querySelector("textarea");
  Object.getOwnPropertyDescriptor(ui.dom.window.HTMLTextAreaElement.prototype, "value").set.call(box, "DP ID does not match");
  box.dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
  dialog.querySelector("form").dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await ui.until(() => ui.calls.filter((c) => c.url === "/api/portal/details-request-action").length === 2, "the decline");
  assert.deepEqual(ui.calls.filter((c) => c.url === "/api/portal/details-request-action")[1].body, { id: "DU-AAAA0001", action: "decline", remark: "DP ID does not match" });
});

test("a checker reads the list and has no Apply or Decline", async (t) => {
  const ui = await open("checker");
  t.after(() => ui.dom.window.close());
  assert.equal(ui.button("Apply"), undefined);
  assert.equal(ui.button("Decline"), undefined);
  assert.match(ui.doc.body.textContent, /DP ID: IN300214/);
});
