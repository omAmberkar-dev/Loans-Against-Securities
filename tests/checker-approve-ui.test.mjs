import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot, command } from "../server/services/index.mjs";

/*
 * The checker's Approve on an application at sanction approval (stage 30), in an
 * in-memory DOM. The server's answer is scripted: first SAP's refusal, then SAP's
 * facility number. Not a visual check.
 */
const appBundle = () =>
  build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text);

test("checker Approve: one request, SAP's error keeps it pending, success shows the Sanction No", async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#proposals",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  // Closed even when an assertion fails: the app's refresh timer would keep the run alive.
  t.after(() => dom.window.close());
  const state = seed();
  const user = { username: "checker", role: "checker" };
  const p = state.proposals.find((x) => x.id === "P2026-005");
  assert.equal(p.stage, 30);
  // The maker's Fee/Charge, as the workspace reads it from T005.
  p.fees = [{ srNo: "10000050", belongsTo: "SANCTION", flowType: "1901", amount: 15000, date: "2026-10-14", posted: false }];
  // Saved in SAP (human, 2026-11-03: only an application SAP has numbered can be pledged in TPI).
  Object.assign(p, { sapSrNo: "10000050", companyCode: "1000" });
  // Another application, saved in SAP: listed by SAP's serial number, not LAS's id.
  const saved = state.proposals.find((x) => x.id !== p.id && x.stage < 31);
  Object.assign(saved, { sapSrNo: "10000047", companyCode: "9990", sanctionName: "UTI LAS credit line" });
  // A third, pending too, but TPI holds no pledging record of it: not the checker's yet.
  const unpledged = state.proposals.find((x) => ![p.id, saved.id].includes(x.id) && x.stage < 31);
  Object.assign(unpledged, { sapSrNo: "10000048", companyCode: "1000" });
  // TPI's records (GET /api/state `pledging`): every line of p and `saved` Pledged (02).
  const pledging = () => ({
    source: "tpi",
    records: [p, saved].map((x) => ({
      companyCode: x.companyCode,
      sanctionNo: x.sapSrNo,
      customerNo: "",
      customerName: "",
      lines: x.collateralLines.map((l) => ({ security: l.securityClass || l.securityId, quantity: l.quantity, status: "02", statusDesc: "Pledged", createdAt: "2026-11-03T09:00:00Z", updatedAt: "2026-11-03T10:00:00Z" })),
    })),
  });
  const requests = [];
  let release,
    attempt = 0;
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok({ ...snapshot(state), pledging: pledging() });
    if (url === "/api/sap/fee-flow-types") return ok({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      requests.push(b);
      await new Promise((r) => (release = r));
      // First SAP refuses; then it creates facility 100352 and the approval is saved.
      if (++attempt === 1)
        return { ok: false, json: async () => ({ error: "SAP did not create the facility: Fill the following required field: VTBFHA-RCOMVALCL" }) };
      command(state, user, b.action, b.payload, { facility: { number: "100352", companyCode: "1000", messages: [] } });
      return ok({ ok: true, id: p.id, sanctionNo: "100352" });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    // Generous: the suite builds several bundles in parallel.
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const dialogs = () => [...doc.querySelectorAll("[role=dialog]")];
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const openApplication = async () => {
    await until(() => [...doc.querySelectorAll(".table-link")].some((b) => b.querySelector("b")?.textContent === "10000050"), "applications list");
    [...doc.querySelectorAll(".table-link")].find((b) => b.querySelector("b")?.textContent === "10000050").click();
    await until(() => dialogs().length === 1, "review dialog");
  };

  await openApplication();
  // Application No (SAP): SAP's serial number and company code; LAS's id only where SAP has none.
  const links = [...doc.querySelectorAll(".table-link")];
  const savedLink = links.find((b) => b.querySelector("b")?.textContent === "10000047");
  assert.ok(savedLink, "the SAP serial number is the link");
  // The number stands alone; the sanction description and the record source have their own columns.
  assert.equal(savedLink.textContent, "10000047");
  assert.match(savedLink.closest("tr").textContent, /UTI LAS credit line/);
  assert.match(savedLink.closest("tr").textContent, /SAP/);
  assert.ok(!links.some((b) => b.querySelector("b")?.textContent === saved.id), "no LAS id for an application SAP holds");
  // Not pledged in TPI: not in the checker's Pending list at all.
  assert.ok(!links.some((b) => b.querySelector("b")?.textContent === "10000048"), "an unpledged application is not the checker's");
  assert.match(savedLink.closest("tr").textContent, /Pledged/);
  const review = dialogs()[0];
  assert.match(review.textContent, /Pending sanction approval/);
  // A little narrower than a detail view: the review width.
  assert.ok(review.classList.contains("wide") && review.classList.contains("preview"));
  // Two sub-tabs (human, 2026-11-05): Application Details open, Fees & Charges (with its count) beside it.
  assert.deepEqual([...review.querySelectorAll('.approval-tabs [role="tab"]')].map((t) => t.textContent), ["Application Details", "Fees & Charges1"]);
  assert.ok(!review.querySelector('[role="tabpanel"][aria-label="Application Details"]').hidden);
  assert.ok(review.querySelector('[role="tabpanel"][aria-label="Fees & Charges"]').hidden);
  assert.ok(review.querySelector('[role="tabpanel"][aria-label="Fees & Charges"] table[aria-label="Fees and charges"]'), "the fees on their own tab");
  assert.equal(review.querySelectorAll("textarea").length, 0, "no remarks box in the view");
  // The maker's Fee/Charge, shown to the checker before approving.
  const feeRow = () => [...review.querySelectorAll('table[aria-label="Fees and charges"] tbody tr td')].map((td) => td.textContent);
  await until(() => feeRow()[0] === "1901 - Loan: Processing Fees", "fee shown");
  assert.deepEqual(feeRow(), ["1901 - Loan: Processing Fees", "15,000.00", "14-10-2026", "Posted on approval"]);
  const approve = button(review, "Approve");
  assert.ok(approve, "Approve shown at stage 30 to a checker");
  // The third decision reads Pushback (it still returns the application to the maker).
  assert.ok(button(review, "Pushback"), "Pushback shown to a checker");
  assert.ok(!button(review, "Return to maker"));

  // Two quick clicks send one request; the button is disabled and busy while SAP works.
  approve.click();
  approve.click();
  await until(() => requests.length === 1, "approve request");
  await pause();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { action: "proposalAdvance", payload: { id: p.id, approve: true, reference: "Sanction approved" } });
  const busy = [...review.querySelectorAll("button")].find((b) => b.textContent.includes("Approving"));
  assert.ok(busy.disabled && busy.getAttribute("aria-busy") === "true");

  // SAP refuses: its message in an error pop-up over the review, which stays pending.
  release();
  await until(() => dialogs().length === 2, "error pop-up");
  const error = dialogs()[1];
  assert.match(error.textContent, /Approval failed/);
  assert.match(error.textContent, /VTBFHA-RCOMVALCL/);
  assert.doesNotMatch(doc.body.textContent, /Successfully Approved/);
  assert.equal(p.stage, 30);
  // Esc closes the error pop-up only; Approve is back.
  // Pressed again while waiting: under load the pop-up can be drawn before its key handler is attached.
  const esc = () => doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => dialogs().length === 1 || (esc(), false), "error closed");
  assert.ok(button(dialogs()[0], "Approve") && !button(dialogs()[0], "Approve").disabled);

  // Approve again: SAP creates the facility; the review closes and the compact notice
  // names it (2026-10-29): no detailed pop-up.
  button(dialogs()[0], "Approve").click();
  await until(() => requests.length === 2, "second request");
  release();
  await until(() => dialogs().length === 0 && doc.querySelector(".toast"), "review closed, notice shown");
  assert.equal(doc.querySelector(".toast").textContent, "Successfully approved — Sanction No. 100352");
  assert.equal(doc.querySelector(".toast-number").textContent, "100352");
  assert.equal(p.stage, 31);

  // Approved, it leaves the Applications list (it is listed under Sanctions), with the number.
  await until(() => ![...doc.querySelectorAll(".table-link")].some((b) => b.querySelector("b")?.textContent === "10000050"), "left the applications list");
  assert.equal(p.sanctionNo, "100352");
  dom.window.close();
});
