/*
 * A Customer Onboarding portal customer's loan journey (human, 2026-10-28): what the LAS maker
 * and checker have done in SAP for them, for the portal's "My loans" page. The portal's
 * application id finds the customer's business partner (PORTAL-<id>, portal-customer.mjs);
 * everything after that is that partner's alone:
 *
 *   sanctions   their ZFS_LAS_WEB_T001 rows (LasSanction), as the workspace maps them
 *   drawdowns   the LasDrawdown rows on those sanctions; disbursed once SAP shows the deal's
 *               disbursement flow (category 10) posted, settled once every flow of the deal
 *               is posted and none falls due after today
 *   invoices    the deal flows SAP shows posted (TBB1 done), one invoice per due month, each
 *               fee its own, as the Invoicing screen groups them (invoiceReport.js)
 *
 * Read from SAP on every request, as the rest of LAS; nothing is kept. What goes back is for
 * the customer: plain status labels, never a remark, a user name or SAP's own error text.
 * The PDFs are the ones the screens and the approval emails build (sanctionMemo.js,
 * drawdownMemo.js, invoicePdf.js), from the same mappers.
 */
import { localStamp } from "../services/index.mjs";
import { workspaceFromSap } from "../workspace/sap-workspace.mjs";
import { invoiceFileName, productTypeName } from "./approval-mail.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { gstTypesOf, PAID_OUT_CATEGORY, readFlowTypes } from "./sap/allocation.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { sapService } from "./sap/customer.mjs";
import { POSTED } from "./sap/disbursement.mjs";
import { LAS_DRAWDOWN_SET } from "./sap/drawdown.mjs";
import { invoiceRows, lasDeals, latestActivity, readDealsFlows } from "./sap/invoice-report.mjs";
import { readLasSanctionRows } from "./sap/loan-sanction.mjs";
import { readAll } from "./sap/security-class.mjs";
import { memoFileName, memoOf, sanctionMemoPdf } from "../../src/modals/details/sanctionMemo.js";
import { drawdownMemoFileName, drawdownMemoOf, drawdownMemoPdf, drawdownOfRequest } from "../../src/pages/loans/drawdownMemo.js";
import { invoicePdf } from "../../src/pages/collections/invoicePdf.js";
import { groupsOf, invoiceKey, invoiceLines, monthLabel, monthOf, totalOf } from "../../src/pages/collections/invoiceReport.js";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
/* The workspace's stages (sap-workspace.mjs STAGE): SAP's Approved and Rejected. */
const APPROVED_STAGE = 80,
  REJECTED_STAGE = 99;

export const SANCTION_LABELS = { under_review: "Under review", approved: "Approved", not_approved: "Not approved" };
export const DRAWDOWN_LABELS = {
  requested: "Requested",
  approved: "Approved",
  disbursed: "Amount disbursed",
  settled: "Settled",
  not_approved: "Not approved",
};

/* A document's id in a URL: the SAP row's company code and number, or the invoice's key. */
const rowId = (companyCode, srNo) => `${text(companyCode)}-${text(srNo)}`;
const invoiceId = (key) => Buffer.from(key).toString("base64url");

/* A service the journey can do without (the names, the flows): null when it is not set up. */
function optionalService(key) {
  try {
    return sapService(key);
  } catch {
    return null;
  }
}

/* A returned application or drawdown is back with the maker: the customer only sees it under review. */
function sanctionStatus(p) {
  if (p.stage === APPROVED_STAGE) return "approved";
  if (p.stage === REJECTED_STAGE) return "not_approved";
  return "under_review";
}
function drawdownStatus(r, deal) {
  if (r.status === "Rejected") return "not_approved";
  if (r.status !== "Approved") return "requested";
  if (deal?.settled) return "settled";
  if (deal?.disbursed) return "disbursed";
  return "approved";
}

/*
 * Per deal, from its flows at the latest activity: disbursed (its money paid out is posted)
 * and settled (everything posted, nothing due after today).
 */
export function dealProgress(flows, types, today) {
  const byDeal = new Map();
  for (const f of flows) {
    const deal = unpadded(f.FinancialTransaction);
    if (!byDeal.has(deal)) byDeal.set(deal, []);
    byDeal.get(deal).push(f);
  }
  const progress = new Map();
  for (const [deal, rows] of byDeal) {
    const posted = (f) => text(f.FinTransFlowPostingStatus) === POSTED;
    const paidOut = rows.filter((f) => text(f.FinTransFlowCategory) === PAID_OUT_CATEGORY || types.get(text(f.FinTransFlowType))?.category === PAID_OUT_CATEGORY);
    const disbursed = paidOut.length > 0 && paidOut.every(posted);
    const lastDue = rows.map((f) => text(f.FinTransFlowPaymentDueDate)).sort().at(-1) || "";
    progress.set(deal, { disbursed, settled: disbursed && rows.every(posted) && lastDue <= today });
  }
  return progress;
}

/*
 * The customer's loans as SAP holds them now: { partner, proposals, requests, deals, invoices }
 * where deals is the progress by deal and invoices the posted invoice groups ({ key, rows }), or
 * null when the flows could not be read (the sanctions and drawdowns still show).
 */
export async function readCustomerLoans(portalId) {
  const partner = await findSapCustomerForApplication(portalId);
  if (!partner) return null;
  const bp = unpadded(partner);
  const [applications, drawdowns] = await Promise.all([
    readLasSanctionRows(sapService("lasSanction")),
    readAll(sapService("lasDrawdown"), LAS_DRAWDOWN_SET, "", "drawdown list"),
  ]);
  const s = workspaceFromSap({ applications, drawdowns });
  s.proposals = s.proposals.filter((p) => unpadded(p.partner) === bp);
  const own = new Set(s.proposals.map((p) => p.id));
  s.requests = s.requests.filter((r) => own.has(r.proposalId));

  let deals = new Map(),
    invoices = [];
  const companies = [...new Set(s.proposals.map((p) => p.companyCode))];
  try {
    const master = sapService("trmMaster");
    const types = await readFlowTypes(master);
    const today = localStamp().date;
    for (const companyCode of companies) {
      const mine = lasDeals(s, companyCode);
      if (!mine.size) continue;
      const flows = latestActivity(await readDealsFlows(sapService("trmFlowPost"), companyCode, [...mine.keys()]));
      for (const [deal, progress] of dealProgress(flows, types, today)) deals.set(`${companyCode}/${deal}`, progress);
      const posted = invoiceRows(flows, { deals: mine, types, gst: gstTypesOf(optionalService("lasAllocation")) }).filter((r) => r.invoiced);
      invoices.push(...groupsOf(posted, invoiceKey));
    }
  } catch (e) {
    console.error(`CUSTOMER_JOURNEY_FLOWS_FAILED portal=${portalId}: ${e.message}`);
    invoices = null;
  }
  return { partner: bp, proposals: s.proposals, requests: s.requests, products: s.products, deals, invoices };
}

const productName = (loans, p) => loans.products?.find((x) => x.id === p.productId)?.name || "";

const sanctionOf = (loans, p) => {
  const status = sanctionStatus(p);
  return {
    id: rowId(p.companyCode, p.sapSrNo),
    sanctionNo: status === "approved" ? p.sanctionNo : "",
    requestNo: p.sapSrNo,
    status,
    statusLabel: SANCTION_LABELS[status],
    product: productName(loans, p),
    limit: p.sanction,
    currency: p.currency,
    startDate: p.startDate,
    endDate: p.endDate,
    appliedOn: p.createdAt || p.proposalDate || "",
    decidedOn: p.approvedOn || p.rejectedOn || "",
    hasDocument: status === "approved",
  };
};

const drawdownOf = (loans, r) => {
  const p = loans.proposals.find((x) => x.id === r.proposalId);
  const deal = r.sapInstrument ? loans.deals.get(`${r.sapInstrument.companyCode}/${unpadded(r.sapInstrument.number)}`) : null;
  const status = drawdownStatus(r, deal);
  return {
    id: rowId(p?.companyCode, r.sapSrNo),
    drawdownNo: r.sapInstrument?.number || "",
    requestNo: r.sapSrNo,
    sanctionNo: p?.sanctionNo || "",
    status,
    statusLabel: DRAWDOWN_LABELS[status],
    amount: r.amount,
    currency: p?.currency || "INR",
    startDate: r.terms.startDate,
    endDate: r.terms.endDate,
    rate: r.terms.rate,
    frequency: r.terms.frequency,
    requestedOn: r.createdAt || "",
    hasDocument: !["requested", "not_approved"].includes(status),
  };
};

const invoiceOf = ({ key, rows }) => {
  const r0 = rows[0];
  const due = r0.kind === "Due";
  return {
    id: invoiceId(key),
    kind: due ? "Dues" : "Charges",
    title: due ? `Dues for ${monthLabel(r0.dueDate)}` : r0.flowName || "Charges",
    month: monthOf(r0.dueDate),
    dueDate: rows.map((r) => r.dueDate).sort().at(-1) || "",
    amount: totalOf(rows),
    currency: r0.currency || "INR",
    sanctionNo: r0.sanctionNo,
    drawdownNo: r0.disbursementNo,
    hasDocument: true,
  };
};

/* The steps of the journey, each done, current, upcoming or stopped, with a line for the customer. */
export function journeySteps({ sanctions, drawdowns, invoices }) {
  const count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const approved = sanctions.filter((x) => x.status === "approved").length;
  const reviewing = sanctions.filter((x) => x.status === "under_review").length;
  const paid = drawdowns.filter((x) => ["disbursed", "settled"].includes(x.status)).length;
  const open = drawdowns.filter((x) => ["requested", "approved"].includes(x.status)).length;
  return [
    { key: "onboarding", label: "Onboarding", state: "done", note: "Your customer account is approved." },
    {
      key: "application",
      label: "Loan application",
      state: sanctions.length ? "done" : "current",
      note: sanctions.length ? `${count(sanctions.length, "application")} received.` : "Your relationship manager will raise your loan application.",
    },
    {
      key: "sanction",
      label: "Sanction",
      state: approved ? "done" : reviewing ? "current" : sanctions.length ? "stopped" : "upcoming",
      note: approved ? `${count(approved, "sanction")} approved.` : reviewing ? "Your application is under review." : sanctions.length ? "Your application was not approved." : "",
    },
    {
      key: "drawdown",
      label: "Drawdowns",
      state: paid ? "done" : open || approved ? "current" : "upcoming",
      note: paid ? `${count(paid, "drawdown")} disbursed.` : open ? `${count(open, "drawdown")} in progress.` : approved ? "You can now request a drawdown." : "",
    },
    {
      key: "invoices",
      label: "Invoices",
      state: invoices?.length ? "done" : paid ? "current" : "upcoming",
      note: invoices?.length ? `${count(invoices.length, "invoice")} issued.` : paid ? "Invoices appear here as dues are raised." : "",
    },
  ];
}

/* GET journey: everything the "My loans" page shows. Not yet a SAP customer: onboarded false. */
export async function customerJourney(portalId) {
  const loans = await readCustomerLoans(portalId);
  if (!loans) return { onboarded: false, steps: [], sanctions: [], drawdowns: [], invoices: [], invoicesAvailable: true };
  const sanctions = loans.proposals.map((p) => sanctionOf(loans, p)).sort((a, b) => b.appliedOn.localeCompare(a.appliedOn));
  const drawdowns = loans.requests.map((r) => drawdownOf(loans, r)).sort((a, b) => b.requestedOn.localeCompare(a.requestedOn));
  const invoices = (loans.invoices || []).map(invoiceOf).sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  return {
    onboarded: true,
    customerNo: loans.partner,
    customerName: loans.proposals.find((p) => p.partnerDesc)?.partnerDesc || "",
    steps: journeySteps({ sanctions, drawdowns, invoices: loans.invoices && invoices }),
    sanctions,
    drawdowns,
    invoices,
    invoicesAvailable: loans.invoices !== null,
  };
}

export const DOCUMENT_KINDS = ["sanction", "drawdown", "invoice"];

/*
 * One document of the customer's: { fileName, bytes }, or null when it is not theirs (or
 * not issued: a memo exists once the sanction or drawdown is approved).
 */
export async function customerDocument(portalId, kind, id) {
  const loans = await readCustomerLoans(portalId);
  if (!loans) return null;
  const today = localStamp().date;
  const master = optionalService("trmMaster");
  if (kind === "sanction") {
    const p = loans.proposals.find((x) => rowId(x.companyCode, x.sapSrNo) === id);
    if (!p || sanctionStatus(p) !== "approved") return null;
    const memo = memoOf(p, { productName: productName(loans, p), productTypeName: await productTypeName(master, p.loanType), today });
    return { fileName: memoFileName(memo), bytes: sanctionMemoPdf(memo) };
  }
  if (kind === "drawdown") {
    const r = loans.requests.find((x) => rowId(loans.proposals.find((p) => p.id === x.proposalId)?.companyCode, x.sapSrNo) === id);
    if (!r || !drawdownOf(loans, r).hasDocument) return null;
    const d = drawdownOfRequest(r, loans.proposals.find((p) => p.id === r.proposalId));
    const memo = drawdownMemoOf(d, { productTypeName: await productTypeName(master, d.productType), today });
    return { fileName: drawdownMemoFileName(memo), bytes: drawdownMemoPdf(memo) };
  }
  if (kind === "invoice") {
    const inv = (loans.invoices || []).find((x) => invoiceId(x.key) === id);
    if (!inv) return null;
    const r0 = inv.rows[0];
    // The address and GSTIN from SAP; without them the invoice still carries the name.
    const c = await readCustomerDetails(sapService("bp"), loans.partner).catch(() => ({}));
    const bytes = invoicePdf({
      date: today,
      invoiceNo: r0.invoiceNo || "",
      currency: r0.currency || "INR",
      customer: { ...c, partner: c.partner || loans.partner, name: c.name || r0.customerName },
      lines: invoiceLines(inv.rows),
    });
    return { fileName: invoiceFileName(loans.partner, { kind: r0.kind, month: monthOf(r0.dueDate), flowType: r0.flowType }), bytes };
  }
  return null;
}
