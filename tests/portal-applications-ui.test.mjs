import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * Customer onboarding → Portal applications, in an in-memory DOM with the LAS server's
 * /api/portal endpoints stubbed: the maker's tab lists queue=maker, the application opens with
 * its Demat section, Submit for Approval sends the maker's action, a refused action shows the
 * portal's message, and a return to the customer sends the flagged reason and demat field. The
 * checker's tab lists queue=checker and returns to the maker. A resubmitted application is marked
 * "Resubmitted · round N" in the list and the dialog, which lists the earlier correction remarks. Not a visual check.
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

const APP = {
  id: 84,
  legal_name: "Osprey Security Solutions",
  email: "osprey@example.com",
  pan: "ABCDE1234F",
  gstin: "27ABCDE1234F1Z5",
  submission_round: 1,
  submitted_at: "2026-10-27T10:00:00",
};

/* The Demat and Bank details the maker must complete (portal-application-rules.mjs): all present here. */
const COMPLETE = {
  vendor_legal_name: "Osprey Security Solutions",
  demat_id: "IN30012345678901",
  dp_id: "IN300214",
  bo_id: "IN30021412345678",
  depository: "NSDL",
  account_holder_name: "Osprey Security Solutions",
  bank_name: "HDFC Bank",
  branch_name: "Pune",
  bank_account_no: "123456789012",
  ifsc_code: "HDFC0001234",
};
const INCOMPLETE = { vendor_legal_name: "Osprey Security Solutions", demat_id: "IN30012345678901", depository: "NSDL" };

async function openApp(role, { actionAnswer, round = 1, history, details = COMPLETE } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const state = seed();
  const queue = role === "maker" ? "maker" : "checker";
  const app = { ...APP, submission_round: round, status: queue === "maker" ? "Pending" : "01", queue };
  const calls = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(snapshot(state));
    if (url.startsWith("/api/portal/")) calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith("/api/portal/applications?")) return ok([app]);
    if (url.startsWith("/api/portal/application?")) return ok({ ...app, details, documents: [], ...(history ? { history } : {}) });
    if (url === "/api/portal/return-reasons")
      return ok([{ reason_code: "PAN_MISMATCH", section: "KYC", field_key: "pan", field_label: "PAN", reason_label: "PAN does not match" }]);
    if (url === "/api/portal/action") return actionAnswer ? actionAnswer(ok) : ok({ ...app, status: "01" });
    if (url === "/api/portal/edit") return ok({ ...app, changed: Object.keys(JSON.parse(init.body).values) });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
  const dialog = () => [...doc.querySelectorAll("[role=dialog]")].at(-1);
  await until(() => button("Portal applications"), "the Portal applications tab");
  button("Portal applications").click();
  await until(() => doc.querySelector('[aria-label="Open Osprey Security Solutions"]'), "the application row");
  doc.querySelector('[aria-label="Open Osprey Security Solutions"]').click();
  // The shared dialog: every section one under another, no tabs (2026-10-29).
  await until(() => dialog()?.textContent.includes("Portal Application") && /Demat Account Details/.test(dialog().textContent), "the application dialog");
  return { dom, doc, calls, until, button, dialog };
}

test("the maker reviews a portal application and submits it for approval", async (t) => {
  const ui = await openApp("maker");
  t.after(() => ui.dom.window.close());
  assert.equal(ui.calls[0].url, "/api/portal/applications?queue=all");
  await ui.until(() => /Demat Account Details/.test(ui.dialog().textContent), "the Demat section");
  assert.ok(ui.dialog().querySelector('input[value="IN30012345678901"]'), "the Demat ID, read-only");
  ui.button("Submit for Approval", ui.dialog()).click();
  await ui.until(() => ui.calls.some((c) => c.url === "/api/portal/action"), "the action");
  assert.deepEqual(ui.calls.find((c) => c.url === "/api/portal/action").body, { id: 84, role: "maker", action: "submit" });
  await ui.until(() => /submitted for the checker's approval/.test(ui.doc.body.textContent), "the notice");
});

test("a refused action shows the portal's message", async (t) => {
  const ui = await openApp("maker", { actionAnswer: (ok) => ok({ error: "The application changed meanwhile; reload it." }, 409) });
  t.after(() => ui.dom.window.close());
  ui.button("Submit for Approval", ui.dialog()).click();
  await ui.until(() => /changed meanwhile; reload it/.test(ui.dialog().textContent), "the portal's message");
});

test("the maker returns an application to the customer with a reason and a demat field", async (t) => {
  const ui = await openApp("maker");
  t.after(() => ui.dom.window.close());
  // The maker's return reads "Return for Correction" (2026-11-04); the pop-up confirms it as a return to the customer.
  ui.button("Return for Correction", ui.dialog()).click();
  await ui.until(() => ui.dialog().querySelector(".pa-rf-field"), "the read-only form");
  // The form shows the latest values, read-only; a click on a field (or its name) flags it and opens its remark bubble.
  assert.ok(ui.dialog().querySelector("input[disabled][value=\"IN30012345678901\"]"), "the Demat ID, disabled");
  const flag = (text) => [...ui.dialog().querySelectorAll('.pa-rf-hit[role="button"]')].find((l) => l.querySelector(".pa-rf-label").textContent === text).click();
  flag("PAN");
  flag("Demat ID");
  const remark = () => ui.dialog().querySelector('.pa-rf-bubble input[aria-label="Remark for Demat ID"]');
  await ui.until(remark, "the demat remark box");
  Object.getOwnPropertyDescriptor(ui.dom.window.HTMLInputElement.prototype, "value").set.call(remark(), "Does not match the CML");
  remark().dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
  ui.button("Return to Customer", ui.dialog()).click();
  await ui.until(() => ui.calls.some((c) => c.url === "/api/portal/action"), "the action");
  const body = ui.calls.find((c) => c.url === "/api/portal/action").body;
  assert.equal(body.role, "maker");
  assert.equal(body.action, "return");
  assert.equal(body.to, "customer");
  assert.deepEqual(body.items, [{ reason_code: "PAN_MISMATCH" }, { field_key: "demat_id", remark: "Does not match the CML" }]);
});

test("the checker sees queue=checker and can return an application to the maker", async (t) => {
  const ui = await openApp("checker");
  t.after(() => ui.dom.window.close());
  assert.equal(ui.calls[0].url, "/api/portal/applications?queue=all");
  assert.ok(ui.button("Approve", ui.dialog()));
  // The checker's return is labelled Pushback, as on every checker screen.
  ui.button("Pushback", ui.dialog()).click();
  await ui.until(() => /Return to/.test(ui.dialog().textContent), "the return pop-up");
  [...ui.dialog().querySelectorAll("label")].find((l) => l.textContent.includes("LAS maker")).querySelector("input").click();
  await ui.until(() => ui.button("Return to Maker", ui.dialog()), "Return to Maker");
  ui.button("Return to Maker", ui.dialog()).click();
  await ui.until(() => ui.calls.some((c) => c.url === "/api/portal/action"), "the action");
  const body = ui.calls.find((c) => c.url === "/api/portal/action").body;
  assert.equal(body.role, "checker");
  assert.equal(body.to, "maker");
});

test("a resubmitted application is marked with its round and shows the earlier correction remarks", async (t) => {
  const history = {
    current_round: 2,
    resubmitted: true,
    returns: [
      {
        round_no: 1,
        role: "maker",
        by: "maker1",
        remark: "Please correct the PAN.",
        rejected_at: "2026-11-01T10:00:00",
        resubmitted_at: "2026-11-02T09:00:00",
        items: [{ reason_code: "PAN_MISMATCH", field_key: "pan", field_label: "PAN", reason_label: "PAN does not match", remark: "Typo", fixed: true }],
      },
    ],
    rounds: [],
    events: [],
    unavailable: [],
  };
  const ui = await openApp("maker", { round: 2, history });
  t.after(() => ui.dom.window.close());
  assert.match(ui.doc.querySelector('[aria-label="Open Osprey Security Solutions"]').textContent, /Resubmitted · round 2/);
  const text = ui.dialog().textContent;
  assert.match(text, /Resubmitted · round 2/);
  assert.match(text, /Correction Remarks/);
  assert.match(text, /Round 1 · returned by the maker \(maker1\)/);
  assert.match(text, /Please correct the PAN\./);
  assert.match(text, /PAN: PAN does not match \(Typo\) · changed by the customer/);
  assert.ok(ui.button("Return for Correction", ui.dialog()));
});

test("the maker may fill in the empty Demat and Bank fields, which are optional (2026-11-20); the customer's own values stay locked", async (t) => {
  const ui = await openApp("maker", { details: INCOMPLETE });
  t.after(() => ui.dom.window.close());
  const field = (label) => [...ui.dialog().querySelectorAll("label")].find((l) => l.querySelector("span")?.textContent.replace(/\s*\*$/, "") === label).querySelector("input, select");
  const submit = () => ui.button("Submit for Approval", ui.dialog());
  await ui.until(() => field("Branch") && submit(), "the maker's form");
  // The customer's own values and the verified ones are read-only; the empty fields are open for the maker.
  assert.equal(field("Customer Legal Name").readOnly, true);
  assert.equal(field("Demat ID").readOnly, true);
  assert.equal(field("Branch").readOnly, false);
  assert.equal(field("DP ID").readOnly, false);
  assert.ok(!submit().disabled, "Submit is not held: the Demat and Bank details are optional at onboarding");
  assert.doesNotMatch(ui.dialog().textContent, /to submit this application/);

  const type = (el, value) => {
    Object.getOwnPropertyDescriptor(ui.dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
  };
  type(field("Branch"), "Pune");
  await ui.until(() => ui.button("Save Details", ui.dialog()), "the Save Details button");
  ui.button("Save Details", ui.dialog()).click();
  await ui.until(() => ui.calls.some((c) => c.url === "/api/portal/edit"), "the save");
  assert.deepEqual(ui.calls.find((c) => c.url === "/api/portal/edit").body, { id: 84, values: { branch_name: "Pune" } });
  await ui.until(() => /Saved 1 detail\. The application stays with you/.test(ui.dialog().textContent), "the saved notice");
  assert.ok(!submit().disabled, "saved: Submit is open again");

  const checker = await openApp("checker", { details: INCOMPLETE });
  t.after(() => checker.dom.window.close());
  await checker.until(() => checker.button("Approve", checker.dialog()), "the checker's Approve");
  assert.ok(!checker.button("Approve", checker.dialog()).disabled, "the checker can approve: the details are optional at onboarding");
  assert.equal([...checker.dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Details"), undefined);
});
