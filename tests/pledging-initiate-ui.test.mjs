import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * The maker's Initiate Pledging on an application's dialog (human, 2026-11-17: "position the
 * Initiate Pledge button following the existing sanction form's button placement"), in an
 * in-memory DOM with the LAS server's endpoints stubbed:
 *
 *   - it is in the dialog's footer row with the other actions (Sanction memo, Edit), rightmost,
 *     never inside the "Collateral & pledging (TPI)" section
 *   - the section says where to find it; TPI's refusal opens a result pop-up (as Approve's does),
 *     and the button stays to try again
 *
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

const REFUSAL = "TPI refused the pledging request (HTTP 400): Collateral 1: LineNo is required.";

async function app(role) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#proposals",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const state = seed();
  // One application waiting for the checker, saved in SAP, with nothing in TPI yet.
  const p = state.proposals.find((x) => x.stage === 10);
  Object.assign(p, { sapSrNo: "10000236", companyCode: "9990" });
  const sent = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok({ ...structuredClone(snapshot(state)), pledging: { source: "tpi", records: [], checkedAt: "2026-11-17T11:18:00" } });
    if (url === "/api/pledging/initiate") {
      sent.push(JSON.parse(init.body));
      return ok({ error: REFUSAL }, 422);
    }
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
  const dialogs = () => [...doc.querySelectorAll("[role=dialog]")];
  const dialog = () => dialogs().find((d) => /Application 10000236/.test(d.textContent));
  const buttonIn = (root, text) => [...(root?.querySelectorAll("button") || [])].find((b) => b.textContent.trim().startsWith(text));
  // The application's row in the Pending table, by its Request Id; clicked until its dialog opens
  // (the lists re-render with each workspace refresh).
  const row = () => [...doc.querySelectorAll("tbody tr")].find((tr) => tr.textContent.includes("10000236"));
  try {
    // The Pending tab: the applications waiting for the checker.
    await until(() => {
      if (dialog()) return true;
      const pendingTab = [...doc.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("Pending"));
      if (!row()) pendingTab?.click();
      row()?.querySelector("button.table-link")?.click();
      return false;
    }, "the application dialog");
  } catch (e) {
    dom.window.close();
    throw e;
  }
  return { dom, doc, until, dialog, dialogs, buttonIn, sent, p };
}

test("the maker's Initiate Pledging is in the dialog's footer, after Edit, not in the collateral section", async (t) => {
  const ui = await app("maker");
  t.after(() => ui.dom.window.close());
  const foot = ui.dialog().querySelector("footer.modal-foot");
  const initiate = ui.buttonIn(foot, "Initiate Pledging");
  assert.ok(initiate, "in the footer");
  // The footer's action row, in order: Sanction memo, Edit, Initiate Pledging (rightmost).
  const row = [...foot.querySelectorAll(".button-row button")].map((b) => b.textContent.trim());
  assert.deepEqual(row.slice(-3), ["Sanction memo", "Edit", "Initiate Pledging"]);
  // Not in the body: the section only says where it is.
  const section = [...ui.dialog().querySelectorAll("section.detail-section")].find((s) => /Collateral & pledging \(TPI\)/i.test(s.querySelector("h3")?.textContent || ""));
  assert.ok(section, "the merged collateral section");
  assert.equal(ui.buttonIn(section, "Initiate Pledging"), undefined);
  assert.match(section.textContent, /Not initiated.*Choose Initiate Pledging below to send it\./);
});

test("TPI's refusal opens a result pop-up and the button stays, to try again", async (t) => {
  const ui = await app("maker");
  t.after(() => ui.dom.window.close());
  ui.buttonIn(ui.dialog().querySelector("footer.modal-foot"), "Initiate Pledging").click();
  await ui.until(() => ui.dialogs().some((d) => /Pledging not initiated/.test(d.textContent)), "the result pop-up");
  assert.deepEqual(ui.sent, [{ companyCode: "9990", srNo: "10000236" }]);
  const result = ui.dialogs().find((d) => /Pledging not initiated/.test(d.textContent));
  assert.match(result.textContent, /Collateral 1: LineNo is required\./);
  assert.match(result.textContent, /Nothing was sent to TPI for pledging/);
  // No red box squeezed into the footer, and the button is back.
  const foot = ui.dialog().querySelector("footer.modal-foot");
  assert.equal(foot.querySelector(".error"), null);
  await ui.until(() => !ui.buttonIn(foot, "Initiate Pledging")?.disabled, "the button back");
});
