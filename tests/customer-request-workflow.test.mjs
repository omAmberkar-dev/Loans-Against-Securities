import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/workspace/seed.mjs";
import { DomainError, command, snapshot } from "../server/services/index.mjs";
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";

/*
 * The checker's Reject and Return for Correction, and the maker's correction of a returned
 * request: the commands (status transitions, who may do what, what is kept), then the screens in
 * an in-memory DOM. Approve and its SAP and email behaviour are covered in
 * customer-request-sap / customer-request-email. Not a visual check.
 */
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const values = (over = {}) => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "ops@acme.example",
  vendorType: "Organization",
  registrationNumber: "U12345MH2014PTC123456",
  cin: "U12345MH2014PTC123456",
  pan: "ABCDE1234F",
  registeredAddress1: "Plot 12, MIDC, Andheri East",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400093",
  accountHolderName: "Acme",
  bankName: "HDFC Bank",
  branchName: "Andheri East",
  accountNumber: "123456789012",
  ifsc: "HDFC0001234",
  accurateDeclaration: true,
  termsDeclaration: true,
  ...over,
});
function pending(over) {
  const s = seed();
  const { id } = command(s, maker, "customerRequestSubmit", { values: values(over), documents: {} });
  return { s, id, r: s.customerRequests.find((x) => x.id === id) };
}
const returned = (s, id) =>
  command(s, checker, "customerRequestReturn", { id, items: ["Address details", "Not a real area"], remarks: "The PIN code does not match the city." });

test("Return for Correction: remarks required, request leaves Pending, keeps its id and data", () => {
  const { s, id, r } = pending();
  assert.throws(() => command(s, checker, "customerRequestReturn", { id, remarks: "" }), /required/);
  assert.throws(() => command(s, checker, "customerRequestReturn", { id, remarks: "no" }), /at least 5/);
  assert.equal(r.status, "Pending", "a refused return changes nothing");
  returned(s, id);
  assert.equal(r.status, "Returned");
  assert.equal(r.returnRemarks, "The PIN code does not match the city.");
  assert.deepEqual(r.returnItems, ["Address details"], "only the form's own parts are kept");
  assert.equal(r.returnedBy, "checker");
  assert.equal(r.id, id);
  assert.equal(r.values.registeredPostalCode, "400093");
  assert.equal(s.customerRequests.length, 1);
  assert.deepEqual(r.history.map((h) => h.event), ["Submitted", "Returned for correction"]);
});

test("Reject: reason required and kept, final, and no way out of it", () => {
  const { s, id, r } = pending();
  assert.throws(() => command(s, checker, "customerRequestReject", { id, reason: "  " }), /required/);
  assert.throws(() => command(s, checker, "customerRequestReject", { id, reason: "bad" }), /at least 5/);
  command(s, checker, "customerRequestReject", { id, reason: "PAN does not match the registration." });
  assert.equal(r.status, "Rejected");
  assert.equal(r.rejectionReason, "PAN does not match the registration.");
  assert.equal(r.rejectedBy, "checker");
  for (const action of ["customerRequestApprove", "customerRequestReject", "customerRequestReturn"])
    assert.throws(() => command(s, checker, action, { id, reason: "again please", remarks: "again please" }), /pending/);
  assert.throws(() => command(s, maker, "customerRequestResubmit", { id, values: values() }), /only a returned request/i);
});

test("only a checker decides, never the maker of the request, and a pending request only", () => {
  const { s, id } = pending();
  for (const action of ["customerRequestReject", "customerRequestReturn"]) {
    assert.throws(() => command(s, maker, action, { id, reason: "not allowed here", remarks: "not allowed here" }), /role cannot/);
    assert.throws(() => command(s, { username: "auditor", role: "auditor" }, action, { id, reason: "not allowed here", remarks: "not allowed here" }), /role cannot/);
    // An admin who is also the maker of the request is the same person.
    assert.throws(() => command(s, { username: "maker", role: "admin" }, action, { id, reason: "not allowed here", remarks: "not allowed here" }), /different users/);
  }
  returned(s, id);
  assert.throws(() => returned(s, id), /pending/, "a returned request cannot be returned again");
  assert.throws(() => command(s, checker, "customerRequestApprove", { id }), /pending/, "nor approved while it is with the maker");
});

test("the maker corrects and resubmits the SAME request: no duplicate, history kept, back with the checker", () => {
  const { s, id, r } = pending();
  returned(s, id);
  const corrected = values({ registeredPostalCode: "400069", registeredCity: "Mumbai" });
  command(s, maker, "customerRequestResubmit", { id, values: corrected, documents: {} });
  assert.equal(s.customerRequests.length, 1, "no second request");
  assert.equal(r.id, id);
  assert.equal(r.status, "Pending");
  assert.equal(r.values.registeredPostalCode, "400069");
  assert.equal(r.returnRemarks, "", "the active return is cleared");
  assert.deepEqual(r.history.map((h) => h.event), ["Submitted", "Returned for correction", "Resubmitted"]);
  assert.match(r.history[1].detail, /PIN code does not match/, "the checker's remarks stay in the history");
  // And the checker can now approve it.
  command(s, checker, "customerRequestApprove", { id });
  assert.equal(r.status, "Approved");
  assert.equal(snapshot(s).customerRequests.length, 1);
});

test("resubmission is for the sending maker, a returned request and valid data only", () => {
  const { s, id, r } = pending();
  assert.throws(() => command(s, maker, "customerRequestResubmit", { id, values: values() }), /only a returned request/i);
  returned(s, id);
  assert.throws(() => command(s, checker, "customerRequestResubmit", { id, values: values() }), /role cannot/);
  assert.throws(() => command(s, { username: "admin", role: "admin" }, "customerRequestResubmit", { id, values: values() }), /only the maker who sent/i);
  assert.throws(() => command(s, maker, "customerRequestResubmit", { id, values: values({ pan: "bad" }) }), /PAN/);
  assert.equal(r.status, "Returned", "a refused resubmission leaves it returned");
  command(s, maker, "customerRequestResubmit", { id, values: values() });
  assert.throws(() => command(s, maker, "customerRequestResubmit", { id, values: values() }), /only a returned request/i);
});

test("one request per PAN still holds across corrections, but a rejected one does not block a new request", () => {
  const s = seed();
  const a = command(s, maker, "customerRequestSubmit", { values: values(), documents: {} }).id;
  const b = command(s, maker, "customerRequestSubmit", { values: values({ pan: "ZYXWV9876Q" }), documents: {} }).id;
  command(s, checker, "customerRequestReturn", { id: b, remarks: "Please check the PAN." });
  // Correcting b to a's PAN would make two requests for one customer.
  assert.throws(() => command(s, maker, "customerRequestResubmit", { id: b, values: values() }), /already pending approval/);
  // A rejected request is final, so its PAN can be sent again as a new request.
  command(s, checker, "customerRequestReject", { id: a, reason: "Registration documents are missing." });
  assert.ok(command(s, maker, "customerRequestResubmit", { id: b, values: values() }));
  assert.throws(() => command(s, maker, "customerRequestSubmit", { values: values(), documents: {} }), /already pending approval/);
});

/* ---------- the screens ---------- */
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

async function openApp(t, state, user, extra = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  t.after(() => dom.window.close());
  const sent = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok({ ...structuredClone(snapshot(state)), ...extra });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      sent.push(b);
      try {
        return ok({ ok: true, message: "done", ...command(state, user, b.action, b.payload) });
      } catch (e) {
        return { ok: false, status: 400, json: async () => ({ error: e.message }) };
      }
    }
    if (url === "/api/verification") return ok({ verified: true, message: "PAN verified." });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what) => {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  };
  const byText = (selector, text) => [...doc.querySelectorAll(selector)].find((b) => b.textContent.trim().includes(text));
  const type = (el, value) => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  return { doc, sent, until, byText, type, dom };
}

test("the checker's record offers Approve, Reject and Return for Correction; Reject asks for a reason first", async (t) => {
  const state = seed();
  const { id } = command(state, maker, "customerRequestSubmit", { values: values(), documents: {} });
  const app = await openApp(t, state, checker);
  await app.until(() => app.doc.querySelector(".cq-identity"), "the queue");
  app.doc.querySelector(".cq-identity").click();
  await app.until(() => app.doc.querySelector(".cq-dialog-foot"), "the record");
  const foot = app.doc.querySelector(".cq-dialog-foot").textContent;
  assert.match(foot, /Reject/);
  assert.match(foot, /Return for Correction/);
  assert.match(foot, /Approve Customer/);

  // Reject Registration: the customer, the warning, a reason box, Cancel and a disabled Reject.
  app.byText(".cq-dialog-foot button", "Reject").click();
  await app.until(() => app.doc.querySelector(".cq-modal"), "the Reject pop-up");
  const modal = app.doc.querySelector(".cq-modal");
  assert.equal(modal.querySelector("h3").textContent, "Reject Registration");
  assert.match(modal.textContent, /Acme Industries Private Limited/);
  assert.match(modal.textContent, /final and cannot be undone/);
  const reason = modal.querySelector("textarea");
  assert.equal(reason.placeholder, "Reason for rejection");
  const confirm = () => app.byText(".cq-modal-foot button", "Reject");
  assert.ok(confirm().disabled, "Reject is disabled with no reason");
  app.type(reason, "no");
  await app.until(() => confirm().disabled, "still disabled for a too-short reason");
  // Cancel changes nothing.
  app.byText(".cq-modal-foot button", "Cancel").click();
  await app.until(() => !app.doc.querySelector(".cq-modal"), "pop-up closed");
  assert.equal(state.customerRequests[0].status, "Pending");
  assert.deepEqual(app.sent, []);

  app.byText(".cq-dialog-foot button", "Reject").click();
  await app.until(() => app.doc.querySelector(".cq-modal"), "the Reject pop-up again");
  app.type(app.doc.querySelector(".cq-modal textarea"), "Registration documents are missing.");
  await app.until(() => !confirm().disabled, "Reject enabled");
  confirm().click();
  await app.until(() => state.customerRequests[0].status === "Rejected", "rejection saved");
  assert.deepEqual(app.sent, [{ action: "customerRequestReject", payload: { id, reason: "Registration documents are missing." } }]);
  assert.equal(state.customerRequests[0].rejectionReason, "Registration documents are missing.");
  await app.until(() => !app.doc.querySelector(".cq-modal") && !app.doc.querySelector(".cq-dialog"), "pop-ups closed");
  assert.match(app.doc.querySelector(".cq-status-tabs").textContent, /Rejected \(1\)/);
});

test("Return for Correction: remarks required, the review shows what will be sent, and the maker can reapply", async (t) => {
  const state = seed();
  const { id } = command(state, maker, "customerRequestSubmit", { values: values(), documents: {} });
  const checkerApp = await openApp(t, state, checker);
  await checkerApp.until(() => checkerApp.doc.querySelector(".cq-identity"), "the queue");
  checkerApp.doc.querySelector(".cq-identity").click();
  await checkerApp.until(() => checkerApp.byText(".cq-dialog-foot button", "Return for Correction"), "the record");
  checkerApp.byText(".cq-dialog-foot button", "Return for Correction").click();
  await checkerApp.until(() => checkerApp.doc.querySelector(".cq-modal"), "the Return pop-up");
  const modal = checkerApp.doc.querySelector(".cq-modal");
  assert.match(modal.querySelector("h3").textContent, /Return for Correction/);
  assert.match(modal.textContent, /Acme Industries Private Limited/);
  const submit = () => checkerApp.byText(".cq-modal-foot button", "Return for Correction");
  assert.ok(submit().disabled, "disabled until there are remarks");
  [...modal.querySelectorAll(".cq-modal-areas label")].find((l) => l.textContent.includes("Address details")).querySelector("input").click();
  checkerApp.type(modal.querySelector("textarea"), "The PIN code does not match the city.");
  await checkerApp.until(() => !submit().disabled, "enabled with remarks");
  const review = modal.querySelector(".cq-modal-review").textContent;
  assert.match(review, /Address details/);
  assert.match(review, /The PIN code does not match the city\./);
  submit().click();
  await checkerApp.until(() => state.customerRequests[0].status === "Returned", "return saved");
  assert.deepEqual(checkerApp.sent, [
    { action: "customerRequestReturn", payload: { id, items: ["Address details"], remarks: "The PIN code does not match the city." } },
  ]);
  await checkerApp.until(() => /No returned|Nothing needs review/.test(checkerApp.doc.body.textContent), "it left the Needs Review tab");

  // The maker: the request is Returned, its remarks are shown, and Edit & resubmit opens it filled in.
  const makerApp = await openApp(t, state, maker);
  await makerApp.until(() => makerApp.doc.querySelector(".cq-identity"), "the maker's queue");
  assert.match(makerApp.doc.querySelector(".cq-table tbody tr").textContent, /Returned/);
  makerApp.doc.querySelector(".cq-identity").click();
  await makerApp.until(() => makerApp.doc.querySelector(".cq-banner-note"), "the returned note");
  const note = makerApp.doc.querySelector(".cq-banner-note").textContent;
  assert.match(note, /Returned for Correction/);
  assert.match(note, /The PIN code does not match the city\./);
  assert.ok(!makerApp.byText(".cq-dialog-foot button", "Approve"), "no checker actions for the maker");
  makerApp.byText(".cq-banner-note button", "Edit & Reapply").click();
  await makerApp.until(() => makerApp.doc.querySelector('[aria-label="Correct customer request"]'), "the correction form");
  assert.equal(makerApp.doc.querySelector("#vendorEmail").value, "ops@acme.example");
  assert.match(makerApp.doc.body.textContent, /The PIN code does not match the city\./);
});

test("the maker sees a SAP-reversed request in Reversed and can edit it before reapplying", async (t) => {
  const state = seed();
  const { id } = command(state, maker, "customerRequestSubmit", { values: values(), documents: {} });
  returned(state, id);
  state.customerRequests[0].email = state.customerRequests[0].values.vendorEmail;
  state.customerRequests[0].values.vendorPhoneCode = "+91";
  state.customerRequests[0].status = "Reversed";
  const app = await openApp(t, state, maker, {
    customerStore: { mode: "sap", canReturn: true, canResubmit: true, canReverse: true },
  });
  await app.until(() => app.doc.querySelector(".cq-identity"), "the maker queue");
  app.byText(".cq-status-tabs button", "Reversed (1)").click();
  await app.until(() => app.doc.querySelector(".cq-identity"), "the reversed request");
  // The status column reads "Correction Required" for SAP's Reversed (lasStatus.js statusText).
  assert.match(app.doc.querySelector(".cq-table tbody tr").textContent, /Correction Required/);
  app.doc.querySelector(".cq-identity").click();
  await app.until(() => app.byText(".cq-banner-note button", "Edit & Reapply"), "the reapply action");
  assert.match(app.doc.querySelector(".cq-banner-note").textContent, /PIN code does not match/);
  app.byText(".cq-banner-note button", "Edit & Reapply").click();
  await app.until(() => app.doc.querySelector('[aria-label="Correct customer request"]'), "editable customer request");
  assert.equal(app.doc.querySelector("#vendorEmail").value, "ops@acme.example");
  assert.equal(app.doc.querySelector("#vendorPhone").value, "9876543210");
  app.doc.querySelector('[aria-label="Verify PAN"]').click();
  await app.until(() => app.doc.querySelector('[data-field="pan"] .vr-verified'), "PAN verification");
  app.byText(".vr-screen button", "Continue").click();
  await app.until(() => app.doc.querySelector('[aria-label="Step 2 of 4"]'), "address step");
  app.byText(".vr-screen button", "Continue").click();
  await app.until(() => app.doc.querySelector('[aria-label="Step 3 of 4"]'), "bank step");
  app.byText(".vr-screen button", "Review request").click();
  await app.until(() => app.byText(".vr-actions button", "Reapply to checker"), "reapply button");
});

test("with SAP as the store the queue offers Approve only, and a SAP failure shows its reason with a Retry", async (t) => {
  const state = seed();
  command(state, maker, "customerRequestSubmit", { values: values(), documents: {} });
  const sap = { customerStore: { mode: "sap", canReject: false, canReturn: false, canResubmit: false } };
  const app = await openApp(t, state, checker, sap);
  await app.until(() => app.doc.querySelector(".cq-identity"), "the queue");
  // The same status tabs as every stage, without Reversed and Rejected (SAP keeps neither here).
  assert.deepEqual([...app.doc.querySelectorAll(".cq-status-tabs button")].map((b) => b.textContent), ["Pending (1)", "Approved (0)", "All (1)"]);
  assert.ok(!app.byText(".cq-toolbar-end button", "Reject"), "no Reject while SAP has no status fields");
  app.doc.querySelector(".cq-identity").click();
  await app.until(() => app.doc.querySelector(".cq-dialog-foot"), "the record");
  const foot = app.doc.querySelector(".cq-dialog-foot").textContent;
  assert.match(foot, /Approve Customer/);
  assert.doesNotMatch(foot, /Reject|Return for Correction/);

  const down = await openApp(t, state, checker, { customerRequests: [], customerStore: { ...sap.customerStore, error: "SAP could not be reached to read the customer requests." } });
  await down.until(() => down.doc.querySelector(".cq-banner"), "the error");
  assert.match(down.doc.querySelector(".cq-banner").textContent, /could not be loaded from SAP: SAP could not be reached/);
  assert.ok(down.byText(".cq-banner button", "Retry"));
  assert.ok(!down.doc.querySelector(".cq-identity"), "no rows shown that SAP did not give");
});
