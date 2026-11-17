import { seed } from "./workspace-data.mjs";
import { command, snapshot, today } from "../../server/services/index.mjs";
import { previewAllocation } from "../../server/services/allocation-queue.mjs";

// Browser -> intercepted HTTP -> production domain commands. No service is forwarded.
// SAP's posting response is simulated; live SAP is covered separately, read-only.
export function workflowWorkspace() {
  const state = seed();
  state.receipts = [];
  const p = state.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Browser Test Infrastructure Limited", sanctionNo: "100352" });
  state.requests.push({ id: "DRW-1", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1000000, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } });
  const sanction = { id: "1000/10000024", Status: "02", ApplicationId: p.id, CompanyCode: "1000", SanctionNumber: "100352", SanctionName: "Browser Test LAS", BusinessPartner: p.partner, BusinessPartnerDescription: p.partnerDesc, Currency: "INR" };
  const drawdown = { id: "DRW-1", companyCode: "1000", srNo: "10000035", businessPartner: p.partner, sanctionNo: "100352", status: "Approved", proposalId: p.id, amount: 1000000, transactionNo: "70000008" };
  const book = [
    { id: "F1", companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008", disbursementDate: "2026-01-01", customer: "700000121", customerName: p.partnerDesc, flowType: "1200", flowName: "Interest Due", sequence: "1", payDate: "2026-01-31", dueDate: "2026-01-31", amount: 1000, allocated: 0, remaining: 1000, priority: 2 },
    { id: "F2", companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008", disbursementDate: "2026-01-01", customer: "700000121", customerName: p.partnerDesc, flowType: "1120", flowName: "Final Repayment", sequence: "2", payDate: "2026-01-31", dueDate: "2026-01-31", amount: 5000, allocated: 0, remaining: 5000, priority: 4 },
  ];
  const calls = [], errors = [], unexpected = [];
  let failure = null, invoice = true, lookupFails = false;
  function postAllocation(payload, user) {
    const results = payload.receiptIds.map((id, i) => {
      const r = state.receipts.find((x) => x.id === id);
      const plan = previewAllocation([{ companyCode: r.companyCode, sanctionNo: r.sanctionNo, customer: r.customerCode.replace(/^0+/, ""), date: r.date, amount: r.unallocated ?? r.amount }], book, payload.allocationDate)[0];
      const allocationNo = String(1000000000 + i);
      r.allocationHistory = plan.dues.map((due) => {
        const f = book.find((x) => x.id === due.id);
        f.allocated += due.allocated;
        f.remaining -= due.allocated;
        return { companyCode: r.companyCode, receiptNo: r.srNo || r.id, allocationNo, date: payload.allocationDate, sanctionNo: r.sanctionNo, disbursementNo: f.disbursementNo, payDate: f.payDate, flowType: f.flowType, flowName: f.flowName, amount: due.allocated, currency: "INR", by: user.username, on: today(), dueAmount: f.amount, dueBalance: f.remaining };
      });
      r.remaining = r.unallocated = plan.remaining;
      if (!r.remaining) Object.assign(r, { status: "Allocated", allocatedBy: user.username, allocatedOn: payload.allocationDate });
      return { status: "S", srNo: r.srNo || r.id, companyCode: r.companyCode, allocationNo, received: r.amount, allocated: r.amount - r.remaining, remaining: r.remaining, full: !r.remaining, dues: plan.dues };
    });
    return { allocationRun: { results }, message: "Allocation posted." };
  }
  async function attach(page, role = "maker", username = role) {
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/src/local-api/install.js", (route) => route.fulfill({ contentType: "text/javascript", body: "/* Isolated functional test adapter */" }));
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.startsWith("/api/")) return route.fallback();
      const path = url.pathname.slice(4), method = route.request().method();
      const user = { username, role };
      const reply = (json, status = 200) => route.fulfill({ status, json });
      if (path === "/me") return reply({ user });
      if (path === "/state") return reply(snapshot(state));
      if (path === "/sap-config") return reply({ mode: "server", relayUrl: "", transport: {}, services: {} });
      if (path === "/sap/connection") return reply({ reachable: true });
      if (path === "/table-layouts") return reply({ tables: {} });
      if (path === "/limit-monitoring/report-run") return reply({ ok: true, alerts: [] });
      if (path === "/sanctions") return reply({ source: "test", records: [sanction] });
      if (path === "/sap/company-codes") return lookupFails ? reply({ error: "SAP company codes temporarily unavailable" }, 503) : reply({ records: [{ code: "1000", name: "Browser Test Company" }, { code: "9990", name: "Other Company" }] });
      if (path === "/sap/business-partners") return reply({ records: [{ partner: p.partner, name: p.partnerDesc, category: "2", customerType: "Organization" }] });
      if (path === "/sap/drawdowns") return reply({ records: [drawdown] });
      if (path === "/sap/treasury-flows") return reply({ source: "test", flows: [{ deal: "70000008", flowType: "1200", direction: "+", amount: 1000, postingStatus: invoice ? "2" : "1", settlement: "unpaid", dueDate: "2026-01-31" }] });
      if (path === "/sap/allocation-book") return reply({ flows: structuredClone(book) });
      if (path === "/command") {
        const body = route.request().postDataJSON();
        calls.push({ user, ...body });
        // A delayed response makes duplicate-click and pending-state checks meaningful.
        await new Promise((done) => setTimeout(done, 120));
        if (failure?.action === body.action) {
          const message = failure.message;
          failure = null;
          return reply({ error: message }, 503);
        }
        try {
          const next = structuredClone(state);
          const result = command(next, user, body.action, body.payload);
          Object.assign(state, next);
          // SAP T007 returns the receipt's remaining balance after approval.
          if (body.action === "receiptApprove") {
            const r = state.receipts.find((x) => x.id === body.payload.id);
            r.remaining = r.unallocated = r.amount;
          }
          return reply({ ok: true, ...result, ...(body.action === "allocationPost" ? postAllocation(body.payload, user) : {}) });
        } catch (e) { return reply({ error: e.message }, e.status || 400); }
      }
      if (method !== "GET") {
        unexpected.push(`${method} ${path}`);
        return reply({ error: "Unexpected test service operation" }, 409);
      }
      return reply({ records: [] });
    });
    await page.goto("/#collections");
    await page.locator(".rc-workflow").waitFor();
  }
  return { state, calls, errors, unexpected, attach, failNext: (action, message) => { failure = { action, message }; }, setInvoice: (v) => { invoice = v; }, setLookupFailure: (v) => { lookupFails = v; } };
}
