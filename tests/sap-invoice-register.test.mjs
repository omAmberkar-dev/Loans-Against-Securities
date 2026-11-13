import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadServices } from "../server/integrations/sap/client.mjs";
import {
  GROUP_TAG,
  buildInvoiceRow,
  completeInvoices,
  invoicePath,
  readInvoiceRegister,
  registerInvoices,
} from "../server/integrations/sap/invoice-register.mjs";
import { invoiceFileName, postedInvoices } from "../server/integrations/approval-mail.mjs";

/*
 * The invoice register (ZFS_LAS_WEB_T010 through ZFS_SD_LASINVOICE, 2026-11-09): LAS creates a
 * flow's row before TBB1 and reads SAP's number back; a Pending row is reused; fees go before
 * their GST; after TBB1 the posted rows get PostStatus 02. Against an in-process fake of the
 * LasInvoice API that numbers rows as the ABAP does (R019's rules, FY:26-27/n): no call here
 * reaches SAP.
 */
const DUES = ["1110", "1140", "1120", "1200"],
  GST = ["1915", "1916", "1917"];
const keyOf = (r) => [r.CompanyCode, r.ProductType, r.SanctionNo, r.DisbursementNo, r.DueDate, r.FlowType].join("|");

async function fakeRegister({ refuse = null, noNumber = false } = {}) {
  const rows = new Map();
  const calls = [];
  let next = 10000001;
  const number = (row) => {
    const month = row.DueDate.slice(0, 7);
    const held = [...rows.values()];
    if (DUES.includes(row.FlowType)) {
      const same = held.find((x) => DUES.includes(x.FlowType) && x.Customer === row.Customer && x.GroupTag === row.GroupTag && x.DueDate.slice(0, 7) === month && x.InvoiceNo);
      if (same) return same.InvoiceNo;
    } else if (GST.includes(row.FlowType)) {
      const fee = held.filter((x) => !DUES.includes(x.FlowType) && !GST.includes(x.FlowType) && x.DisbursementNo === row.DisbursementNo && x.DueDate === row.DueDate && x.InvoiceNo).at(-1);
      if (fee) return fee.InvoiceNo;
    }
    return `FY:26-27/${next++}`;
  };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const send = (status, body, headers = {}) => {
        res.writeHead(status, { "content-type": "application/json", "x-csrf-token": "t", ...headers });
        res.end(body === undefined ? "" : JSON.stringify(body));
      };
      const pathName = decodeURIComponent(url.pathname);
      calls.push({ method: req.method, path: pathName, query: decodeURIComponent(url.search), body: raw ? JSON.parse(raw) : undefined, ifMatch: req.headers["if-match"] });
      const one = pathName.match(/LasInvoice\(CompanyCode='([^']*)',ProductType='([^']*)',SanctionNo='([^']*)',DisbursementNo='([^']*)',DueDate=([\d-]+),FlowType='([^']*)'\)$/);
      if (req.method === "GET" && one) {
        const row = rows.get(one.slice(1).join("|"));
        return row ? send(200, { ...row, "@odata.etag": `W/"${row.v}"` }) : send(404, { error: { message: "Not found" } });
      }
      if (req.method === "GET" && pathName.endsWith("/LasInvoice")) return send(200, { value: [...rows.values()] });
      if (req.method === "GET") return send(200, {});
      if (req.method === "POST" && pathName.endsWith("/LasInvoice")) {
        const row = JSON.parse(raw);
        if (refuse && row.FlowType === refuse) return send(400, { error: { message: "Number range ZFS_LAS05 has no interval 01" } });
        const saved = { ...row, InvoiceNo: noNumber ? "" : number(row), InvoiceDate: "2026-11-09", v: 1 };
        rows.set(keyOf(saved), saved);
        return send(201, saved);
      }
      if (req.method === "PATCH" && one) {
        const row = rows.get(one.slice(1).join("|"));
        Object.assign(row, JSON.parse(raw), { v: row.v + 1 });
        return send(200, row);
      }
      send(405, {});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/sap/opu/odata4/sap/zfs_sb_lasinvoice_o4_api/srvd_a2x/sap/zfs_sd_lasinvoice/0001`;
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-inv-")), "sap-services.json");
  writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasInvoice: { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 2000, base } } }));
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const service = loadServices(file).get("lasInvoice");
  return { service, rows, calls, close: () => new Promise((r) => server.close(r)) };
}

const deal = { deal: "70000054", sanctionNo: "100098", customer: "0700000461", rate: 12, calcMethod: "ACT/365" };
const f = (flowType, dueDate, amount, flowName = "") => ({ id: `9990|70000054|1|${flowType}|${dueDate}`, flowType, flowName, dueDate, amount, productType: "23A", currency: "INR" });

test("a flow's register row: its key, what LAS knows, Pending, no number of its own", () => {
  assert.deepEqual(buildInvoiceRow("9990", deal, f("1200", "2026-12-06", 2958.9, "Loan: Interest Due")), {
    CompanyCode: "9990",
    ProductType: "23A",
    SanctionNo: "100098",
    DisbursementNo: "70000054",
    DueDate: "2026-12-06",
    FlowType: "1200",
    FlowDescription: "Loan: Interest Due",
    Customer: "0700000461",
    InvoiceAmount: 2958.9,
    Currency: "INR",
    InterestCalcMethod: "ACT/365",
    InterestRate: 12,
    GroupTag: GROUP_TAG,
    PostStatus: "01",
  });
  // Rate and method are the interest flow's only; an amount is never negative.
  const fee = buildInvoiceRow("9990", deal, f("1901", "2026-11-06", -6000));
  assert.deepEqual([fee.InterestCalcMethod, fee.InterestRate, fee.InvoiceAmount], ["", 0, 6000]);
  assert.equal(invoicePath(buildInvoiceRow("9990", deal, f("1200", "2026-12-06", 1))), "LasInvoice(CompanyCode='9990',ProductType='23A',SanctionNo='100098',DisbursementNo='70000054',DueDate=2026-12-06,FlowType='1200')");
});

test("before TBB1: each flow gets SAP's number; Dues of a month share one, GST takes its fee's, a Pending row is reused", async (t) => {
  const sap = await fakeRegister();
  t.after(sap.close);
  // GST listed before its fee on purpose: LAS creates the fee first.
  const flows = [f("1916", "2026-11-06", 540), f("1901", "2026-11-06", 6000), f("1200", "2026-12-06", 2958.9), f("1110", "2026-12-06", 21428.57), f("1200", "2027-01-06", 3057.53)];
  const first = await registerInvoices(sap.service, "9990", deal, flows);
  const no = Object.fromEntries(first.map((x) => [x.flowId.split("|").slice(3).join(" "), x.invoiceNo]));
  assert.equal(no["1901 2026-11-06"], "FY:26-27/10000001", "the fee first");
  assert.equal(no["1916 2026-11-06"], no["1901 2026-11-06"], "GST on its fee's number");
  assert.equal(no["1110 2026-12-06"], no["1200 2026-12-06"], "one invoice for December's dues");
  assert.notEqual(no["1200 2027-01-06"], no["1200 2026-12-06"], "January is another invoice");
  assert.ok(first.every((x) => x.created));
  assert.deepEqual(sap.calls.filter((c) => c.method === "POST").map((c) => c.body.FlowType), ["1901", "1200", "1110", "1200", "1916"]);

  // A posting that failed left the rows Pending: posting again reuses them, no new number.
  const posts = sap.calls.filter((c) => c.method === "POST").length;
  const again = await registerInvoices(sap.service, "9990", deal, flows);
  assert.equal(sap.calls.filter((c) => c.method === "POST").length, posts);
  assert.deepEqual(again.map((x) => x.invoiceNo).sort(), first.map((x) => x.invoiceNo).sort());
  assert.ok(again.every((x) => !x.created));
});

test("no number, no posting: SAP's refusal, or a row saved without a number, stops it", async (t) => {
  const refusing = await fakeRegister({ refuse: "1200" });
  t.after(refusing.close);
  await assert.rejects(registerInvoices(refusing.service, "9990", deal, [f("1200", "2026-12-06", 1)]), (e) => /no invoice number, so nothing was posted: Number range ZFS_LAS05 has no interval 01/.test(e.message));
  const blank = await fakeRegister({ noNumber: true });
  t.after(blank.close);
  await assert.rejects(registerInvoices(blank.service, "9990", deal, [f("1901", "2026-11-06", 6000)]), (e) => /without an invoice number, so nothing was posted\. Check number range ZFS_LAS05\./.test(e.message));
});

test("after TBB1: posted rows go to 02 with their ETag; a done row is left; a missing one is told, never thrown", async (t) => {
  const sap = await fakeRegister();
  t.after(sap.close);
  const dec = f("1200", "2026-12-06", 2958.9),
    jan = f("1200", "2027-01-06", 3057.53);
  await registerInvoices(sap.service, "9990", deal, [dec]);
  const done = await completeInvoices(sap.service, "9990", deal, [dec, jan]);
  assert.equal(done.completed, 1);
  assert.equal(done.errors.length, 1);
  assert.match(done.errors[0], /flow 1200 due 2027-01-06: it has no invoice row/);
  const patch = sap.calls.find((c) => c.method === "PATCH");
  assert.deepEqual(patch.body, { PostStatus: "02" });
  assert.equal(patch.ifMatch, 'W/"1"');
  // Marked once: completing again sends nothing.
  const patches = sap.calls.filter((c) => c.method === "PATCH").length;
  assert.equal((await completeInvoices(sap.service, "9990", deal, [dec])).completed, 1);
  assert.equal(sap.calls.filter((c) => c.method === "PATCH").length, patches);
});

test("the report reads the register by company code and due range, keyed as the report's rows", async (t) => {
  const sap = await fakeRegister();
  t.after(sap.close);
  await registerInvoices(sap.service, "9990", deal, [f("1200", "2026-12-06", 2958.9)]);
  const held = await readInvoiceRegister(sap.service, { companyCode: "9990", dueFrom: "2026-12-01", dueTo: "2026-12-31" });
  assert.match(sap.calls.at(-1).query, /\$filter=CompanyCode eq '9990' and DueDate ge 2026-12-01 and DueDate le 2026-12-31/);
  // The report's rows carry the deal without leading zeros.
  assert.equal(held.get("9990|70000054|1200|2026-12-06")?.InvoiceNo, "FY:26-27/10000001");
});

test("the customer's email: each invoice PDF carries SAP's number, and is named by it", () => {
  const posting = {
    deal: "70000054",
    picked: [
      { ...f("1200", "2026-12-06", 2958.9), invoiceNo: "FY:26-27/10000002" },
      { ...f("1110", "2026-12-06", 21428.57), invoiceNo: "FY:26-27/10000002" },
    ],
    alsoDue: [{ ...f("1901", "2026-11-06", 6000), invoiceNo: "FY:26-27/10000001" }, { ...f("1106", "2026-11-06", 300000), paidOut: true }],
  };
  const invoices = postedInvoices(posting, deal);
  assert.deepEqual(invoices.map((i) => [i.kind, i.invoiceNo, i.lines.length]), [["Due", "FY:26-27/10000002", 2], ["Fee", "FY:26-27/10000001", 1]]);
  assert.equal(invoiceFileName("700000461", invoices[0]), "Invoice_FY_26-27_10000002.pdf");
  // Without a number, as before: customer and month.
  assert.equal(invoiceFileName("700000461", { kind: "Due", month: "2026-12", invoiceNo: "" }), "Invoice_700000461_2026-12.pdf");
});
