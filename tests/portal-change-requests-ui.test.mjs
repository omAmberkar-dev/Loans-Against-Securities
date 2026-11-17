import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * Customer onboarding → Portal change requests, in an in-memory DOM with the LAS server's
 * /api/portal change-request endpoints stubbed (as tests/portal-applications-ui.test.mjs): the list
 * reads queue=all; the dialog compares each changed field (Field / Current / Requested, by its
 * label); the maker forwards, returns to the customer and rejects (the exact change-action bodies,
 * a remark required for return and reject); the checker approves after a confirm, sees the
 * four-eyes refusal, and returns to the maker; a locked request warns and holds Forward back; each
 * role sees only its own queue's actions, and a checker none on a request in the maker's queue.
 * Not a visual check.
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const REQ = {
  id: 31,
  portal_customer_id: 84,
  customer_name: "Osprey Security Solutions",
  customer_email: "osprey@example.com",
  changed_fields: ["contact_no", "bank_account_no", "ifsc_code"],
  requested_at: "2026-11-15T10:00:00",
  maker_actor: null,
  checker_actor: null,
  updated_at: "2026-11-15T10:00:00",
};

async function openRequest(role, { queue = role, locked = false, actionAnswer } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const state = seed();
  const row = { ...REQ, queue, status: queue === "maker" ? "update requested" : "sent for approval" };
  const calls = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(snapshot(state));
    if (url.startsWith("/api/portal/")) calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url === "/api/portal/change-requests?queue=all") return ok([row]);
    if (url.startsWith("/api/portal/change-request?"))
      return ok({
        ...row,
        old_values: { contact_no: "9800000001", bank_account_no: "1234567890", ifsc_code: "HDFC0000001" },
        new_values: { contact_no: "9800000002", bank_account_no: "5555666677", ifsc_code: "ICIC0000002" },
        current_values: { contact_no: "9800000001", bank_account_no: "1234567890", ifsc_code: "HDFC0000001" },
        rejection_reason: null,
        locked,
        locked_reason: locked ? "The customer's loan is disbursed." : null,
        history: [{ action: "update requested", actor: "customer", before_value: null, after_value: "update requested", created_at: "2026-11-15T10:00:00" }],
      });
    if (url === "/api/portal/change-action") return actionAnswer ? actionAnswer(ok) : ok({ ok: true });
    if (url.startsWith("/api/portal/applications?")) return ok([]);
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 600));
  }
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
  const dialog = () => [...doc.querySelectorAll("[role=dialog]")].at(-1);
  const foot = () => dialog().querySelector("footer");
  const typeRemark = (text) => {
    const box = dialog().querySelector("textarea");
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(box, text);
    box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const actions = () => calls.filter((c) => c.url === "/api/portal/change-action").map((c) => c.body);
  await until(() => button("Portal change requests"), "the Portal change requests tab");
  button("Portal change requests").click();
  await until(() => doc.querySelector('[aria-label="Open Osprey Security Solutions"]'), "the request row");
  doc.querySelector('[aria-label="Open Osprey Security Solutions"]').click();
  await until(() => dialog()?.textContent.includes("Change Request") && /Requested Changes/.test(dialog().textContent), "the request dialog");
  return { dom, doc, calls, until, button, dialog, foot, typeRemark, actions };
}

test("the dialog compares each changed field by its label, Current against Requested", async (t) => {
  const ui = await openRequest("maker");
  t.after(() => ui.dom.window.close());
  assert.ok(ui.calls.some((c) => c.url === "/api/portal/change-requests?queue=all"));
  assert.match(ui.doc.querySelector(".cq-table").textContent, /Contact No, Account No, IFSC/);
  const rows = [...ui.dialog().querySelectorAll('table[aria-label="Requested changes"] tbody tr')].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );
  assert.deepEqual(rows, [
    ["Contact No", "9800000001", "9800000002"],
    ["Account No", "1234567890", "5555666677"],
    ["IFSC", "HDFC0000001", "ICIC0000002"],
  ]);
  assert.match(ui.dialog().textContent, /History/);
});

test("the maker forwards a change request to the checker", async (t) => {
  const ui = await openRequest("maker");
  t.after(() => ui.dom.window.close());
  assert.equal(ui.button("Approve", ui.foot()), undefined, "no checker action for the maker");
  ui.button("Forward to Checker", ui.foot()).click();
  await ui.until(() => ui.actions().length, "the action");
  assert.deepEqual(ui.actions(), [{ id: 31, role: "maker", action: "forward" }]);
  await ui.until(() => /was forwarded to the checker/.test(ui.doc.body.textContent), "the notice");
});

test("the maker returns a change request to the customer with a remark", async (t) => {
  const ui = await openRequest("maker");
  t.after(() => ui.dom.window.close());
  ui.button("Return to Customer", ui.foot()).click();
  await ui.until(() => /Return the change/.test(ui.dialog().textContent), "the return pop-up");
  assert.ok(ui.button("Return to Customer", ui.foot()).disabled, "no remark, no return");
  ui.typeRemark("The new IFSC does not match the bank");
  await ui.until(() => !ui.button("Return to Customer", ui.foot()).disabled, "the remark");
  ui.button("Return to Customer", ui.foot()).click();
  await ui.until(() => ui.actions().length, "the action");
  assert.deepEqual(ui.actions(), [{ id: 31, role: "maker", action: "return", remark: "The new IFSC does not match the bank" }]);
});

test("the maker rejects a change request with a remark", async (t) => {
  const ui = await openRequest("maker");
  t.after(() => ui.dom.window.close());
  ui.button("Reject", ui.foot()).click();
  await ui.until(() => /Reject Change Request/.test(ui.dialog().textContent), "the reject pop-up");
  ui.typeRemark("Bank proof not provided");
  await ui.until(() => !ui.button("Reject", ui.foot()).disabled, "the remark");
  ui.button("Reject", ui.foot()).click();
  await ui.until(() => ui.actions().length, "the action");
  assert.deepEqual(ui.actions(), [{ id: 31, role: "maker", action: "reject", remark: "Bank proof not provided" }]);
});

test("a locked change request warns and holds Forward back", async (t) => {
  const ui = await openRequest("maker", { locked: true });
  t.after(() => ui.dom.window.close());
  assert.match(ui.dialog().textContent, /cannot be applied now: The customer's loan is disbursed\./);
  assert.ok(ui.button("Forward to Checker", ui.foot()).disabled);
  assert.ok(!ui.button("Return to Customer", ui.foot()).disabled, "it can still be returned");
});

test("the checker approves after a confirm; the four-eyes refusal shows", async (t) => {
  const ui = await openRequest("checker", { actionAnswer: (ok) => ok({ error: "Another checker must approve this change." }, 409) });
  t.after(() => ui.dom.window.close());
  assert.equal(ui.button("Forward to Checker", ui.foot()), undefined, "no maker action for the checker");
  ui.button("Approve", ui.foot()).click();
  await ui.until(() => /Approve the change/.test(ui.dialog().textContent), "the confirm");
  assert.equal(ui.actions().length, 0, "nothing sent before the confirm");
  ui.button("Approve", ui.foot()).click();
  await ui.until(() => ui.actions().length, "the action");
  assert.deepEqual(ui.actions(), [{ id: 31, role: "checker", action: "approve" }]);
  await ui.until(() => /Another checker must approve this change/.test(ui.dialog().textContent), "the refusal");
});

test("the checker returns a change request to the maker with a remark", async (t) => {
  const ui = await openRequest("checker");
  t.after(() => ui.dom.window.close());
  ui.button("Return to Maker", ui.foot()).click();
  await ui.until(() => /Return the change request to the maker/.test(ui.dialog().textContent), "the return pop-up");
  ui.typeRemark("Check the bank proof again");
  await ui.until(() => !ui.button("Return to Maker", ui.foot()).disabled, "the remark");
  ui.button("Return to Maker", ui.foot()).click();
  await ui.until(() => ui.actions().length, "the action");
  assert.deepEqual(ui.actions(), [{ id: 31, role: "checker", action: "return", remark: "Check the bank proof again" }]);
  await ui.until(() => /was returned to the maker/.test(ui.doc.body.textContent), "the notice");
});

test("a checker sees no actions on a request in the maker's queue", async (t) => {
  const ui = await openRequest("checker", { queue: "maker" });
  t.after(() => ui.dom.window.close());
  for (const label of ["Reject", "Return to", "Forward to Checker", "Approve"]) assert.equal(ui.button(label, ui.foot()), undefined, label);
});
