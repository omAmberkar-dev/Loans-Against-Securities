import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/seed.mjs";
import { snapshot, command } from "../server/domain.mjs";

/* One esbuild bundle, shared by the tests below: building src/main.jsx twice doubles the
   slowest part of this file for no extra coverage. */
let bundle;
const appBundle = () =>
  (bundle ??= build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl" },
    plugins: [
      {
        name: "omit-styles",
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({
            contents: "",
            loader: "js",
          }));
        },
      },
    ],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text));

// Component tests in an in-memory DOM, not browser automation or a visual check.
test("React screens render and application form persists through the API boundary", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    {
      url: "http://localhost/#overview",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: vc,
    },
  );
  const state = seed();
  const user = { username: "maker", role: "maker" };
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        const next = structuredClone(state);
        data = command(next, user, b.action, b.payload);
        Object.assign(state, next);
      } else throw new Error("Unknown API path");
      return { ok: true, json: async () => data };
    } catch (e) {
      return { ok: false, json: async () => ({ error: e.message }) };
    }
  };
  dom.window.eval(await appBundle());
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn) {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(
      "DOM state not reached: " +
        dom.window.document.body.textContent.slice(0, 800),
    );
  }
  const doc = dom.window.document;
  await until(() => doc.querySelector(".sidebar"));
  assert.match(doc.body.textContent, /Your lending operations, at a glance/);
  for (const hash of [
    "customers",
    "proposals",
    "collateral",
    "loans",
    "collections",
    "risk",
    "masterdata",
    "accounting",
    "reports",
    "settings",
    "overview",
  ]) {
    dom.window.location.hash = hash;
    await until(() =>
      doc.querySelector(".sidebar nav button.active")?.textContent.includes(
        {
          customers: "Customer onboarding",
          proposals: "Applications",
          collateral: "Collateral",
          loans: "Loans",
          collections: "Collections",
          risk: "Margin",
          masterdata: "Master data",
          accounting: "SAP accounting",
          reports: "Reports",
          settings: "Settings",
          overview: "Overview",
        }[hash],
      ),
    );
    assert.ok(doc.querySelector(".panel"), "Panel rendered on " + hash);
  }
  // The customer code and the SAP customer number are separate columns from the
  // internal id, and from each other.
  dom.window.location.hash = "customers";
  await until(() =>
    doc
      .querySelector(".sidebar nav button.active")
      ?.textContent.includes("Customer onboarding"),
  );
  await until(() => doc.querySelector(".panel table th"));
  const customerHeaders = [...doc.querySelectorAll(".panel table th")].map(
    (th) => th.textContent.trim(),
  );
  for (const label of ["Customer ID", "Customer code", "SAP customer"])
    assert.ok(
      customerHeaders.includes(label),
      `${label} column missing; saw ${customerHeaders.join(", ")}`,
    );

  // A seeded, fully onboarded customer shows both codes rather than a dash.
  const firstRow = [...doc.querySelectorAll(".panel table tbody tr")][0];
  const cells = [...firstRow.querySelectorAll("td")].map((td) =>
    td.textContent.trim(),
  );
  assert.ok(
    cells.some((v) => /^LASC-\d{6}$/.test(v)),
    `no customer code in the first row: ${cells.join(" | ")}`,
  );
  assert.ok(
    cells.some((v) => v.startsWith("SIM-C-")),
    `no SAP customer in the first row: ${cells.join(" | ")}`,
  );

  // The customers table filter list includes the finalised "Ops approved" status.
  const statusFilterOptions = [
    ...doc.querySelectorAll('select[aria-label="Filter status"] option'),
  ].map((o) => o.textContent.trim());
  assert.ok(
    statusFilterOptions.includes("Ops approved"),
    `Ops approved missing from status filter; saw ${statusFilterOptions.join(", ")}`,
  );

  // The "KYC verified" tile counts customers who have passed KYC (Verified or Ops
  // approved), so it must be non-zero for seeded data.
  const kycVerifiedTile = [...doc.querySelectorAll(".summary-strip span")].find(
    (s) => s.textContent.includes("KYC verified"),
  );
  assert.ok(kycVerifiedTile, "KYC verified tile not found");
  assert.notEqual(
    kycVerifiedTile.querySelector("b").textContent.trim(),
    "0",
    "KYC verified tile reads 0 for seeded data",
  );
  dom.window.location.hash = "reports";
  await until(() => doc.querySelector(".report-tree"));
  assert.equal(doc.querySelectorAll(".report-group").length, 6);
  /* The report links only — the rail also carries its own collapse control, which is
     exercised below. */
  for (const button of [...doc.querySelectorAll(".report-tree li button")]) {
    button.click();
    await until(() => button.getAttribute("aria-current") === "true");
    assert.ok(doc.querySelector(".report-body .panel"));
  }
  // The rail folds to a strip and comes back, and the report keeps its place either way.
  const railToggle = doc.querySelector(".report-tree .rail-toggle");
  assert.ok(railToggle, "report rail has no collapse control");
  railToggle.click();
  await until(() => doc.querySelector(".report-layout.rail-closed"));
  assert.equal(railToggle.getAttribute("aria-expanded"), "false");
  assert.ok(
    doc.querySelector(".report-body .panel"),
    "the report disappeared when the rail was collapsed",
  );
  railToggle.click();
  await until(() => !doc.querySelector(".report-layout.rail-closed"));
  assert.equal(railToggle.getAttribute("aria-expanded"), "true");
  [...doc.querySelectorAll(".report-tree li button")]
    .find((b) => b.textContent === "List of customers · with status")
    .click();
  await until(() =>
    doc.querySelector('select[aria-label="Filter KYC status"]'),
  );
  const filter = doc.querySelector('select[aria-label="Filter KYC status"]');
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLSelectElement.prototype,
    "value",
  ).set.call(filter, "Ops approved");
  filter.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  await until(
    () =>
      doc.querySelector(".report-body .table-count").textContent ===
      "3 records",
  );
  doc.querySelector('button[aria-label="Open Audit trail"]').click();
  await until(
    () => doc.querySelector(".report-body h3").textContent === "Audit trail",
  );
  assert.ok(doc.querySelector('select[aria-label="Filter User"]'));
  assert.ok(doc.querySelector('select[aria-label="Filter Action"]'));
  // Report changes reset filters, and the mobile drawer closes when navigating.
  doc.querySelector('button[aria-label="Toggle navigation"]').click();
  await until(() => doc.querySelector(".sidebar.open"));
  [...doc.querySelectorAll(".sidebar nav button")]
    .find((b) => b.textContent === "Overview")
    .click();
  await until(
    () =>
      !doc.querySelector(".sidebar.open") && !doc.querySelector(".report-tree"),
  );
  const newApp = [...doc.querySelectorAll("button")].find(
    (b) => b.textContent === "New application",
  );
  newApp.click();
  await until(() => doc.querySelector("[role=dialog]"));
  const form = doc.querySelector("[role=dialog] form");
  const selects = form.querySelectorAll("select");
  const set = (el, value) => {
    const proto =
      el.tagName === "SELECT"
        ? dom.window.HTMLSelectElement.prototype
        : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(
      new dom.window.Event(el.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
  };
  set(selects[0], "C0001");
  await pause();
  set(selects[1], "LAS01");
  await pause();
  const amount = form.querySelector("input[type=number]");
  set(amount, "100000");
  await pause();
  form.dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => state.proposals.length === 7);
  await until(() => !doc.querySelector("[role=dialog]"));
  assert.equal(state.proposals[0].requested, 100000);
  assert.equal(state.proposals[0].stage, 10);
  dom.window.location.hash = "proposals";
  await until(() =>
    doc
      .querySelector(".sidebar nav button.active")
      ?.textContent.includes("Applications"),
  );
  [...doc.querySelectorAll(".table-link")]
    .find((b) => b.textContent === state.proposals[0].id)
    .click();
  await until(() => doc.querySelector("[role=dialog]"));
  assert.match(
    doc.querySelector("[role=dialog]").textContent,
    /Linked collateral/,
  );
  assert.match(
    doc.querySelector("[role=dialog]").textContent,
    /Repayment schedule/,
  );
  assert.deepEqual(errors, []);
  dom.window.close();
});

/*
 * Spec §5.3 from the operator's side: an operations user must be able to finish onboarding
 * from the customer detail modal. Before this, the tiles and the filter told operations
 * which customers were waiting and the modal offered them nothing to do about it.
 */
test("operations approves and rejects a verified customer from the customer modal", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    {
      url: "http://localhost/#customers",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: vc,
    },
  );
  const state = seed();
  // A customer walked to "Verified" by a different maker and checker, so the four-eyes
  // rule on the operations gate is satisfied.
  const maker = { username: "maker", role: "maker" };
  const checker = { username: "checker", role: "checker" };
  const created = command(state, maker, "customerCreate", {
    name: "Operations Gate Ltd",
    pan: "AAACG1234Q",
    type: "Corporate",
    email: "ops-gate@example.com",
    phone: "9876500066",
    address: "5 Gate Road",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400005",
    dematBank: "Wire Bank",
    dpId: "IN300066",
    dematId: "10000066",
  });
  command(state, maker, "customerDedupe", { id: created.id });
  for (const type of ["PAN", "Address proof", "COI", "MOA"])
    command(state, maker, "documentAdd", {
      id: created.id,
      name: `${type}.pdf`,
      type,
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  command(state, maker, "customerSubmit", { id: created.id });
  command(state, checker, "customerApprove", { id: created.id });
  const customer = () => state.customers.find((c) => c.id === created.id);
  assert.equal(customer().status, "Verified");

  const user = { username: "operations", role: "operations" };
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        const next = structuredClone(state);
        data = command(next, user, b.action, b.payload);
        Object.assign(state, next);
      } else throw new Error("Unknown API path");
      return { ok: true, json: async () => data };
    } catch (e) {
      return { ok: false, json: async () => ({ error: e.message }) };
    }
  };
  dom.window.eval(await appBundle());
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn) {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(
      "DOM state not reached: " +
        dom.window.document.body.textContent.slice(0, 800),
    );
  }
  const doc = dom.window.document;
  const openCustomer = async () => {
    dom.window.location.hash = "customers";
    await until(() =>
      doc
        .querySelector(".sidebar nav button.active")
        ?.textContent.includes("Customer onboarding"),
    );
    await until(() =>
      [...doc.querySelectorAll(".table-link")].some(
        (b) => b.textContent === created.id,
      ),
    );
    [...doc.querySelectorAll(".table-link")]
      .find((b) => b.textContent === created.id)
      .click();
    await until(() => doc.querySelector("[role=dialog]"));
  };
  const button = (label) =>
    [...doc.querySelectorAll("[role=dialog] button")].find(
      (b) => b.textContent === label,
    );

  await until(() => doc.querySelector(".sidebar"));
  // The tile that tells operations there is something waiting.
  const waiting = [...doc.querySelectorAll(".summary-strip span")].find((s) =>
    s.textContent.includes("Awaiting operations approval"),
  );
  assert.ok(waiting, "Awaiting operations approval tile not found");
  assert.notEqual(waiting.querySelector("b").textContent.trim(), "0");

  await openCustomer();
  assert.ok(button("Approve for operations"), "no operations approval action");
  assert.ok(button("Reject for operations"), "no operations rejection action");

  // A rejection reason shorter than five characters is refused, and the server's own
  // sentence is what the operator is shown.
  button("Reject for operations").click();
  await until(() => doc.querySelector("[role=dialog] form"));
  const reason = doc.querySelector("[role=dialog] form input");
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value",
  ).set.call(reason, "no");
  reason.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  doc
    .querySelector("[role=dialog] form")
    .dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
  await until(() =>
    /at least five characters/i.test(
      doc.querySelector("[role=dialog] .error")?.textContent || "",
    ),
  );
  assert.equal(
    customer().status,
    "Verified",
    "a refused rejection must not move the customer",
  );

  // The same form with a real reason returns the customer to the maker.
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value",
  ).set.call(reason, "documents do not match PAN");
  reason.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  doc
    .querySelector("[role=dialog] form")
    .dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
  await until(() => customer().status === "Draft");
  assert.equal(customer().verifiedBy, "");

  // Walk it back to Verified and approve it through the modal instead.
  command(state, maker, "customerDedupe", { id: created.id });
  command(state, maker, "customerSubmit", { id: created.id });
  command(state, checker, "customerApprove", { id: created.id });
  await until(() => !doc.querySelector("[role=dialog]"));
  await openCustomer();
  button("Approve for operations").click();
  await until(() => customer().status === "Ops approved");
  assert.equal(customer().opsApprovedBy, "operations");
  // Simulation writes a local reference; live mode writes the real SAP number here.
  assert.match(customer().sapCustomer, /^SIM-C-/);
  assert.deepEqual(errors, []);
  dom.window.close();
});
