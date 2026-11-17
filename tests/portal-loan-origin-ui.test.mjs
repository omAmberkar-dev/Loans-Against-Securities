import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * An application a customer made on the portal, in the maker's normal Applications list (human,
 * 2026-11-16): its row carries a Portal badge (GET /api/portal/loan-origins stubbed), and its view
 * says "Applied through Portal" with the portal customer id, the purpose, the securities as given and
 * the remarks; one raised in LAS shows neither. The retired "Portal loan applications" tab is gone.
 * In-memory DOM, not a visual check.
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

const ORIGIN = {
  portalId: "84",
  submittedAt: "2026-11-16T05:00:00.000Z",
  purpose: "Working capital for the festive season",
  collateral: [{ security_name: "Infosys Ltd", isin: "INE009A01021", quantity: "1500" }],
  remarks: "Please call before 5 pm",
  requestedAmount: 2500000,
  tenureMonths: 12,
};

for (const role of ["maker", "checker"]) {
  test(`${role}: the portal's application shows the Portal badge in the list and "Applied through Portal" in its view`, async (t) => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: "http://localhost/#proposals",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
    });
    t.after(() => dom.window.close());
    const state = seed();
    // The checker's Pending lists only what TPI has pledged: both pending applications are, here.
    const [portal, own] = ["P2026-006", "P2026-004"].map((id) => state.proposals.find((p) => p.id === id));
    Object.assign(portal, { companyCode: "9990", sapSrNo: "00000021" });
    Object.assign(own, { companyCode: "9990", sapSrNo: "00000022" });
    const pledging = {
      source: "tpi",
      records: [portal, own].map((x) => ({
        companyCode: x.companyCode,
        sanctionNo: x.sapSrNo,
        customerNo: "",
        customerName: "",
        lines: x.collateralLines.map((l) => ({ security: l.securityClass || l.securityId, quantity: l.quantity, status: "02", statusDesc: "Pledged" })),
      })),
    };
    const asked = [];
    dom.window.fetch = async (url) => {
      const ok = (data) => ({ ok: true, status: 200, json: async () => data });
      asked.push(url);
      if (url === "/api/me") return ok({ user: { username: role, role } });
      if (url === "/api/state") return ok({ ...snapshot(state), pledging });
      if (url === "/api/portal/loan-origins") return ok({ origins: { [portal.id]: ORIGIN } });
      return ok({ records: [] });
    };
    dom.window.eval(await bundle);
    const doc = dom.window.document;
    async function until(fn, what) {
      for (let i = 0; i < 250; i++) {
        if (fn()) return;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`Not reached ${what}: ` + [...doc.querySelectorAll("tr")].map((tr) => [...tr.querySelectorAll("[aria-label]")].map((a) => a.getAttribute("aria-label")).join(",") + " :: " + tr.textContent).join(" || ").slice(0, 1500));
    }
    const pendingTab = () => [...doc.querySelectorAll("button,[role=tab]")].find((b) => /^Pending/.test(b.textContent.trim()));
    await until(pendingTab, "the Pending tab");
    pendingTab().click();
    // A row by its Request Id (SAP's serial number without its zeros), the row's open link.
    const linkOf = (id) => [...doc.querySelectorAll("button.table-link")].find((b) => b.textContent.trim() === String(Number(state.proposals.find((p) => p.id === id).sapSrNo)));
    const rowOf = (id) => linkOf(id)?.closest("tr");
    await until(() => rowOf(portal.id) && rowOf(own.id) && /Portal/.test(rowOf(portal.id).textContent), "both pending rows, the portal one badged");
    assert.match(rowOf(portal.id).querySelector(".badge.blue")?.textContent || "", /Portal/);
    assert.ok(![...rowOf(own.id).querySelectorAll(".badge")].some((b) => /Portal/.test(b.textContent)), "one raised in LAS has no Portal badge");
    assert.ok(asked.includes("/api/portal/loan-origins"));
    assert.ok(![...doc.querySelectorAll("button")].some((b) => /Portal loan applications/.test(b.textContent)), "the retired tab is gone");
    assert.ok(!asked.some((u) => u.startsWith("/api/portal/loan-application")), "the retired endpoints are not called");

    linkOf(portal.id).click();
    const dialog = () => [...doc.querySelectorAll("[role=dialog]")].at(-1);
    await until(() => dialog()?.textContent.includes("Applied through Portal"), "the portal source in the view");
    const text = dialog().textContent;
    for (const s of ["Portal customer id", "84", ORIGIN.purpose, ORIGIN.remarks, "Infosys Ltd", "INE009A01021", "1500", "Securities offered by the customer"])
      assert.ok(text.includes(s), `the view shows ${s}`);
  });
}
