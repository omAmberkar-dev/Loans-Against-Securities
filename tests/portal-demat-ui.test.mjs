import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { rowToRequest } from "../server/integrations/sap/customer-requests.mjs";

/*
 * The Demat Account Details of a portal customer on LAS's Customer Onboarding view screens (human,
 * 2026-11-16), for the maker and for the checker, in an in-memory DOM with the LAS server's
 * endpoints stubbed: the portal application's dialog (Customer onboarding → Portal applications)
 * before approval, and the customer record (Customer requests, CustomerRequestDialog.jsx) its T009
 * row becomes after it. Every one of the four values shows exactly as entered: a numeric ID keeps
 * its leading zeros (they are not SAP numbers to ALPHA-convert). The MSME status decides which
 * registration shows (2026-11-16): a Registered MSME its Udyam number only, any other its CIN only.
 * Not a visual check.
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

const NAME = "Kestrel Holdings Private Limited";
const DEMAT = { demat_id: "0012345678", dp_id: "01208160", bo_id: "0120816000123456", depository: "CDSL" };
const SHOWN = ["0012345678", "01208160", "0120816000123456", "CDSL"];
/* What the portal returns: a Registered MSME holding a leftover CIN, which is not shown. */
const APP = {
  id: 91,
  legal_name: NAME,
  email: "kestrel@example.com",
  pan: "AAKCK1234Q",
  submission_round: 1,
  submitted_at: "2026-11-16T10:00:00",
  details: { vendor_legal_name: NAME, vendor_type: "Organization", msme_status: "Registered", udyam_number: "UDYAM-MH-12-1234567", cin: "U12345MH2014PTC123456", ...DEMAT },
  documents: [],
};
/* The T009 row the checker's approval wrote, read back as the onboarding queue reads it. */
const REQUEST = rowToRequest({
  RequestID: "1000000601",
  BusinessPartner: "300000601",
  ClientName: NAME,
  CustomerType: "02",
  MsmeStatus: "03",
  UdyamRegNo: "UDYAM-MH-12-7654321",
  Pan: "AAKCK1234Q",
  Email: "kestrel@example.com",
  MobileNo: "+919876543210",
  status: "02",
  CreatedBy: "PORTAL",
  ChangedBy: "checker",
  ...DEMAT,
});

async function app(role, { requests = [], application = APP } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const state = seed();
  state.customerRequests = requests;
  const queue = role === "maker" ? "maker" : "checker";
  const portalApp = { ...application, status: queue === "maker" ? "Pending" : "01", queue };
  dom.window.fetch = async (url) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(structuredClone(snapshot(state)));
    if (url.startsWith("/api/portal/applications?")) return ok([portalApp]);
    if (url.startsWith("/api/portal/application?")) return ok(portalApp);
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
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(text));
  const dialog = () => [...doc.querySelectorAll("[role=dialog]")].at(-1);
  /* A titled section of the open dialog: { label: value }, from its definition list, or from the maker's form (label and input). */
  const sectionOf = (title) => {
    const s = [...dialog().querySelectorAll("section.detail-section")].find((x) => x.querySelector("h3")?.textContent === title);
    if (!s) return null;
    const pairs = [...s.querySelectorAll("dt")];
    if (pairs.length) return Object.fromEntries(pairs.map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
    return Object.fromEntries([...s.querySelectorAll("label")].map((l) => [l.querySelector("span").textContent.replace(/\s*\*$/, ""), l.querySelector("input, select")?.value ?? ""]));
  };
  /* Clicks what `find` gives until `opened` holds: the lists re-render with each workspace refresh. */
  const openUntil = (find, opened, what) =>
    until(() => {
      if (opened()) return true;
      find()?.click();
      return false;
    }, what);
  return { dom, doc, until, button, dialog, sectionOf, openUntil };
}

for (const role of ["maker", "checker"]) {
  test(`the ${role} sees the portal application's four Demat fields, as entered`, async (t) => {
    const ui = await app(role);
    t.after(() => ui.dom.window.close());
    await ui.openUntil(() => ui.button("Portal applications"), () => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), "the application row");
    await ui.openUntil(() => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), () => ui.dialog() && ui.sectionOf("Demat Account Details"), "the Demat section");
    assert.deepEqual(Object.values(ui.sectionOf("Demat Account Details")), SHOWN);
    assert.deepEqual(Object.keys(ui.sectionOf("Demat Account Details")), ["Demat ID", "DP ID", "BO ID", "Depository"]);
    // Registered: the Udyam number only.
    const compliance = ui.sectionOf("Registration & Compliance");
    assert.equal(compliance["Udyam No"], "UDYAM-MH-12-1234567");
    assert.equal(compliance.CIN, undefined);
    // The application is in this role's queue, so it can act on it.
    assert.ok(ui.button(role === "maker" ? "Submit for Approval" : "Approve", ui.dialog()));
  });

  test(`the ${role} is told when the portal sent no Demat fields, never shown no section at all`, async (t) => {
    // As a portal whose database lacks the demat columns (demat_account.sql not run): the four keys are absent.
    const { demat_id, dp_id, bo_id, depository, ...withoutDemat } = APP.details;
    const ui = await app(role, { application: { ...APP, details: withoutDemat } });
    t.after(() => ui.dom.window.close());
    await ui.openUntil(() => ui.button("Portal applications"), () => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), "the application row");
    await ui.openUntil(() => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), () => ui.dialog() && ui.sectionOf("Demat Account Details"), "the Demat section");
    if (role === "maker") {
      // The maker fills the four in: empty inputs, and the note says so.
      assert.deepEqual(Object.values(ui.sectionOf("Demat Account Details")), ["", "", "", ""]);
      assert.match(ui.dialog().querySelector(".demat-missing").textContent, /portal sent no demat account details.*Fill in the Demat ID/);
    } else {
      assert.deepEqual(ui.sectionOf("Demat Account Details"), {}, "no fields, only the note");
      assert.match(ui.dialog().querySelector(".demat-missing").textContent, /portal sent no demat account details.*return the application for correction/);
    }
  });

  test(`the ${role} sees the approved customer's four Demat fields on its customer record`, async (t) => {
    const ui = await app(role, { requests: [REQUEST] });
    t.after(() => ui.dom.window.close());
    // Under All: an approved customer is not pending for anyone.
    await ui.openUntil(() => ui.button("All"), () => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), "the customer row");
    await ui.openUntil(() => ui.doc.querySelector(`[aria-label="Open ${NAME}"]`), () => ui.dialog() && ui.sectionOf("Demat Account Details"), "the Demat section");
    assert.match(ui.dialog().textContent, /Customer Record/);
    assert.deepEqual(Object.values(ui.sectionOf("Demat Account Details")), SHOWN);
    // Not applicable: the CIN's place (T009 holds no CIN), never a leftover Udyam number.
    assert.equal(ui.sectionOf("Registration & Compliance")["Udyam No"], undefined);
  });
}
