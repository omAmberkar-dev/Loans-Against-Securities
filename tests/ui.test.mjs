import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/db/seed.mjs";
import { snapshot, command } from "../server/services/index.mjs";
import { readSanctions } from "../server/integrations/sap/sanctions.mjs";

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
  /* SAP's two pick lists as /api/sap/* hands them over, and the confirmation
     prepareCommand would make from them before proposalCreate runs. */
  const SAP_CODES = [
    { code: "1000", name: "NIIF IFL" },
    { code: "2000", name: "NIIF Infra" },
  ];
  const SAP_PARTNERS = [
    { partner: "1000000001", name: "Ravi Kumar", category: "1", customerType: "Individual" },
    { partner: "1000000042", name: "Acme Infra Ltd", category: "2", customerType: "Organization" },
    { partner: "0300000123", name: "ABC Infrastructure Pvt. Ltd.", category: "2", customerType: "Organization" },
  ];
  let sent;
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/sanctions") data = readSanctions(state);
      else if (url === "/api/sap/company-codes") data = { records: SAP_CODES };
      else if (url === "/api/sap/business-partners") data = { records: SAP_PARTNERS };
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        const next = structuredClone(state);
        const bp = SAP_PARTNERS.find((p) => p.partner === b.payload.partner);
        if (b.action === "proposalCreate") sent = b.payload;
        data = command(next, user, b.action, b.payload, bp && { businessPartner: bp });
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
  const field = (label) =>
    [...form.querySelectorAll(".field")].find(
      (f) => f.querySelector("span").textContent.replace(" *", "") === label,
    );
  const control = (label) => field(label).querySelector("input,select");
  // Both lists come from SAP when the form opens; nothing is listed from the local master.
  await until(
    () =>
      control("Company code").options.length === 3 &&
      control("Customer").options.length === 4,
  );
  assert.deepEqual(
    [...control("Customer").options].slice(1).map((o) => o.value),
    ["1000000001", "1000000042", "0300000123"],
  );
  // Leading zeros are dropped from what is shown, never from the value.
  assert.equal(
    control("Customer").options[3].textContent,
    "300000123 – ABC Infrastructure Pvt. Ltd.",
  );
  set(control("Customer"), "1000000042");
  await pause();
  // Company code leads the form, then the one "Customer" field and its type.
  const labels = [...form.querySelectorAll(".field > span")].map((s) =>
    s.textContent.replace(" *", ""),
  );
  assert.deepEqual(labels.slice(0, 3), ["Company code", "Customer", "Customer type"]);
  for (const gone of ["Customer ID", "Customer code", "Customer name", "Customer status", "Loan type", "Collateral category"])
    assert.ok(!labels.includes(gone), `${gone} should not be a label`);
  // BP number and name read together; the BP number is the value submitted.
  assert.equal(control("Customer").value, "1000000042");
  assert.equal(
    control("Customer").selectedOptions[0].textContent,
    "1000000042 – Acme Infra Ltd",
  );
  assert.ok(!field("Customer").querySelector("span[aria-hidden]"));
  // The customer type follows the business partner's SAP category, read-only.
  assert.equal(control("Customer type").value, "Organization");
  assert.ok(control("Customer type").readOnly);
  set(control("Customer"), "1000000001");
  await pause();
  assert.equal(control("Customer type").value, "Individual");
  set(control("Customer"), "1000000042");
  await pause();
  // Three fields to a row, in its own grid.
  assert.ok(form.querySelector(".form-grid").classList.contains("cols-3"));
  set(control("Requested amount (₹)"), "1L");
  await pause();
  // Leaving the field rewrites the shorthand as the figure, in the field itself.
  control("Requested amount (₹)").dispatchEvent(
    new dom.window.FocusEvent("focusout", { bubbles: true }),
  );
  await pause();
  assert.equal(control("Requested amount (₹)").value, "1,00,000");
  // Penal interest is a percentage, required, capped at the server's 50%.
  const penal = control("Penal interest (%)");
  set(penal, "60");
  await pause();
  assert.match(field("Penal interest (%)").textContent, /more than 50%/);
  set(penal, "2");
  await pause();
  penal.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  await pause();
  assert.equal(penal.value, "2%");
  // The three sections, each holding only its own fields, plus the collateral lines.
  const sections = {};
  let current;
  for (const el of form.querySelector(".form-grid").children)
    if (el.tagName === "H3") sections[(current = el.textContent)] = [];
    else if (el.classList.contains("field"))
      sections[current].push(el.querySelector("span").textContent.replace(" *", ""));
  assert.deepEqual(sections, {
    "Customer and application details": ["Company code", "Customer", "Customer type"],
    "Loan application details": [
      "Requested amount (₹)",
      "Start date",
      "End date",
      "Penal interest (%)",
    ],
    "Collateral details": ["Collateral value (₹)", "LTV (%)", "Max loan amount (₹)"],
  });
  assert.deepEqual(
    [...form.querySelectorAll("h3")].map((h) => h.textContent),
    [
      "Customer and application details",
      "Loan application details",
      "Collateral details",
    ],
  );
  assert.equal(form.querySelectorAll(".field").length, 9);
  // The form is widened so every collateral column fits.
  assert.ok(form.closest(".modal").classList.contains("full"));
  // No company code is assumed: it starts empty, and each shows with its SAP name.
  assert.equal(control("Company code").value, "");
  assert.equal(control("Company code").options[2].textContent, "2000 – NIIF Infra");
  set(control("Company code"), "2000");
  await pause();
  assert.ok(!field("Proposal date"));
  set(control("Start date"), "2026-09-25");
  set(control("End date"), "2026-09-01");
  await pause();
  assert.match(
    field("End date").textContent,
    /Cannot be before the start date/,
  );
  set(control("End date"), "2029-09-24");
  // Collateral lines: the type narrows the securities; price comes from the master.
  const line = (what, n) =>
    form.querySelector(`[aria-label="${what}, line ${n}"]`);
  const button = (text) =>
    [...form.querySelectorAll("button")].find((b) => b.textContent === text);
  assert.ok(line("Security", 1).disabled);
  set(line("Collateral type", 1), "Equity Shares");
  await pause();
  const equity = [...line("Security", 1).options].slice(1).map((o) => o.value);
  assert.deepEqual(equity, ["SEC01", "SEC02", "SEC03", "SEC04", "SEC05"]);
  // The type brings its policy LTV (equity 50%), which stays editable per line.
  assert.equal(line("LTV %", 1).value, "50");
  set(line("Security", 1), "SEC02");
  await pause();
  set(line("Quantity", 1), "1000");
  await pause();
  button("Add collateral").click();
  await pause();
  set(line("Collateral type", 2), "Equity Shares");
  await pause();
  set(line("Security", 2), "SEC05");
  await pause();
  // A third line, of another type, is added and then deleted by its checkbox.
  button("Add collateral").click();
  await pause();
  set(line("Collateral type", 3), "Debt MF");
  await pause();
  assert.deepEqual(
    [...line("Security", 3).options].slice(1).map((o) => o.value),
    ["SEC06", "SEC07", "SEC08"],
  );
  assert.equal(line("LTV %", 3).value, "90");
  form.querySelector('[aria-label="Select collateral line 3"]').click();
  await pause();
  button("Delete selected").click();
  await pause();
  assert.ok(!line("Collateral type", 3));
  // Each line keeps its own LTV: line 2 is lent against at 40%, not the policy 50%.
  set(line("LTV %", 2), "40%");
  await pause();
  // Line 2 has no quantity yet: no total, and the save is refused with a message.
  assert.equal(control("Collateral value (₹)").value, "");
  form.dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() =>
    form.querySelector(".error")?.textContent.includes("Line 2"),
  );
  assert.equal(state.proposals.length, 6);
  set(line("Quantity", 2), "3000");
  await pause();
  // 1000 × 1,500 + 3000 × 1,800; the max loan is 15L × 50% + 54L × 40%, and
  // neither is typed.
  assert.equal(control("Collateral value (₹)").value, "₹69,00,000");
  assert.equal(control("Max loan amount (₹)").value, "₹29,10,000");
  assert.equal(control("LTV (%)").value, "42.17%");
  assert.ok(control("LTV (%)").readOnly);
  assert.ok(control("Collateral value (₹)").readOnly);
  assert.ok(control("Max loan amount (₹)").readOnly);
  form.dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => state.proposals.length === 7);
  // The BP number, never its name, and loan type LAS with no loan type input.
  assert.equal(sent.partner, "1000000042");
  assert.equal(sent.loanType, "LAS");
  assert.equal(sent.customerId, undefined);
  assert.equal(sent.productId, undefined);
  assert.equal(state.proposals[0].partner, "1000000042");
  assert.equal(state.proposals[0].partnerDesc, "Acme Infra Ltd");
  assert.equal(state.proposals[0].customerType, "Organization");
  assert.equal(state.proposals[0].loanType, "LAS");
  assert.equal(state.proposals[0].productId, "LAS01");
  // An unlinked partner becomes a draft LAS customer carrying the BP number.
  const linked = state.customers.find((c) => c.id === state.proposals[0].customerId);
  assert.equal(linked.sapCustomer, "1000000042");
  assert.equal(linked.type, "Corporate");
  assert.equal(linked.status, "Draft");
  // Only plain numbers reach the API.
  assert.equal(typeof sent.requested, "number");
  assert.equal(state.proposals[0].requested, 100000);
  assert.equal(state.proposals[0].companyCode, "2000");
  assert.equal(state.proposals[0].penalCharges, 2);
  assert.equal(state.proposals[0].collateralValue, 6900000);
  // The application's LTV is the blend: 29.1L ÷ 69L.
  assert.equal(state.proposals[0].ltvPercent, 42.17);
  assert.equal(state.proposals[0].maxLoanAmount, 2910000);
  assert.deepEqual(
    state.proposals[0].collateralLines.map((l) => [
      l.securityId,
      l.quantity,
      l.value,
      l.ltvPercent,
      l.maxLoanAmount,
    ]),
    [
      ["SEC02", 1000, 1500000, 50, 750000],
      ["SEC05", 3000, 5400000, 40, 2160000],
    ],
  );
  // Rate from the loan type's loan master entry, tenure from the dates.
  assert.equal(state.proposals[0].rate, 12);
  assert.equal(state.proposals[0].tenure, 36);
  assert.equal(state.proposals[0].stage, 10);
  // Saving opens the new application by its Application ID; the sanction number is
  // assigned on save but is not part of the application detail.
  const sanctionNo = state.proposals[0].sanctionNo;
  assert.match(sanctionNo, /^SIM-SAN-/);
  await until(() =>
    doc
      .querySelector("[role=dialog]")
      ?.textContent.includes(state.proposals[0].id),
  );
  assert.ok(
    !doc.querySelector("[role=dialog]").textContent.includes(sanctionNo),
  );
  assert.ok(!doc.querySelector("[role=dialog] form"));
  doc.querySelector('button[aria-label="Close dialog"]').click();
  await until(() => !doc.querySelector("[role=dialog]"));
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
  // The detail shows only what the Maker entered, in the form's own sections.
  const detail = doc.querySelector("[role=dialog]").textContent;
  for (const heading of [
    "Customer & application details",
    "Loan application details",
    "Collateral details",
    "Collateral summary",
  ])
    assert.ok(detail.includes(heading), heading);
  assert.match(detail, /SEC02/);
  assert.match(detail, /SEC05/);
  assert.doesNotMatch(
    detail,
    /Sanction limit|Confirmed drawing power|Outstanding|Available to draw|Repayment schedule|Facility activity/,
  );
  doc.querySelector('button[aria-label="Close dialog"]').click();
  await until(() => !doc.querySelector("[role=dialog]"));
  // The Sanctions tab lists the sample records and the application just raised.
  [...doc.querySelectorAll(".tabs button")]
    .find((b) => b.textContent === "Sanctions")
    .click();
  await until(() =>
    doc.querySelector(".table-count")?.textContent.includes("6 records"),
  );
  assert.match(doc.body.textContent, /Sample sanction records/);
  [...doc.querySelectorAll(".table-link")]
    .find((b) => b.textContent === sanctionNo)
    .click();
  await until(() =>
    doc
      .querySelector("[role=dialog]")
      ?.textContent.includes("Interest / security details"),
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
      else if (url === "/api/sanctions") data = readSanctions(state);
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

/* No fallback list: when SAP cannot answer, the form says why and will not save. */
test("the application form shows an SAP list failure and refuses to save", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost/#overview", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc },
  );
  const state = seed();
  const user = { username: "maker", role: "maker" };
  const commands = [];
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sanctions") return ok(readSanctions(state));
    if (url === "/api/sap/company-codes") return ok({ records: [] });
    if (url === "/api/sap/business-partners")
      return { ok: false, json: async () => ({ error: "SAP could not be reached, so the customer list could not be loaded." }) };
    if (url === "/api/command") commands.push(url);
    return { ok: false, json: async () => ({ error: "Unknown API path" }) };
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const until = async (fn) => {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("DOM state not reached: " + doc.body.textContent.slice(0, 500));
  };
  await until(() => [...doc.querySelectorAll("button")].some((b) => b.textContent === "New application"));
  [...doc.querySelectorAll("button")].find((b) => b.textContent === "New application").click();
  await until(() => doc.querySelector("[role=dialog] form"));
  const form = doc.querySelector("[role=dialog] form");
  const field = (label) =>
    [...form.querySelectorAll(".field")].find((f) => f.querySelector("span").textContent.replace(" *", "") === label);
  await until(() => /could not be reached/.test(field("Customer").textContent));
  assert.match(field("Company code").textContent, /SAP returned no company codes/);
  assert.ok(field("Customer").querySelector("select").disabled);
  assert.equal(field("Customer").querySelectorAll("option").length, 1, "no fallback customers");
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => form.querySelector(".error"));
  assert.match(form.querySelector(".error").textContent, /Company code: SAP returned no company codes/);
  assert.equal(commands.length, 0);
  assert.deepEqual(errors, []);
  dom.window.close();
});
