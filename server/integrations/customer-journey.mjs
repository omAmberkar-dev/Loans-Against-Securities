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
 * Each sanction and drawdown also carries its stage (stage, stageLabel) and the dated steps
 * that led there (stageHistory), for the portal's notification bell: raised by the
 * relationship manager (maker), with the checker, returned to the maker, approved or not,
 * and for a drawdown disbursed and settled. They come only from what SAP holds: the row's
 * Status with its created and changed dates, and the deal's flows. SAP keeps only the
 * latest Status, so an earlier return that was since corrected leaves no step of its own
 * (the resubmission shows as "updated and sent to the checker again").
 *
 * Read from SAP on every request, as the rest of LAS; nothing is kept. What goes back is for
 * the customer: plain status labels, never a remark, a user name or SAP's own error text.
 * The PDFs are the ones the screens and the approval emails build (sanctionMemo.js,
 * drawdownMemo.js, invoicePdf.js), from the same mappers.
 */
import { localStamp } from "../services/index.mjs";
import { workspaceFromSap } from "../workspace/sap-workspace.mjs";
import { invoiceFileName, productTypeName } from "./approval-mail.mjs";
import { refundDocumentOf, refundsOf } from "./refund-documents.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { ALLOCATION_SET, gstTypesOf, PAID_OUT_CATEGORY, readFlowTypes } from "./sap/allocation.mjs";
import { dueRow } from "./customer-finance.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { sapService } from "./sap/customer.mjs";
import { POSTED } from "./sap/disbursement.mjs";
import { LAS_DRAWDOWN_SET } from "./sap/drawdown.mjs";
import { invoiceKeyOf, readInvoiceRegister } from "./sap/invoice-register.mjs";
import { addPenal, invoiceRows, lasDeals, latestActivity, monthEndOf, readDealsFlows } from "./sap/invoice-report.mjs";
import { sapStamp } from "./sap/loan-sanction.mjs";
import { collateralRead, customerCollateral, NO_COLLATERAL, readSanctionRowsWithCollateral } from "./customer-collateral.mjs";
import { readCustomerFees } from "./customer-fees.mjs";
import { pledgeOf, readTpiPledging } from "./customer-pledge.mjs";
import { readAll } from "./sap/security-class.mjs";
import { memoFileName, memoOf, sanctionMemoPdf } from "../../src/modals/details/sanctionMemo.js";
import { drawdownMemoFileName, drawdownMemoOf, drawdownMemoPdf, drawdownOfRequest } from "../../src/pages/loans/drawdownMemo.js";
import { invoicePdf } from "../../src/pages/collections/invoicePdf.js";
import { groupsOf, invoiceKey, invoiceLines, monthLabel, monthOf, totalOf } from "../../src/pages/collections/invoiceReport.js";

import { AGREEMENT_STAGE, SANC_STAGE } from "../../src/utils/sanctionAgreement.js";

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

/*
 * The stages a sanction or drawdown can be in for the customer (stage), how each reads, and the
 * steps of its stageHistory: { key, label, on }. A step's label is the portal's own wording,
 * never SAP's text, a remark or a user.
 */
export const STAGE_LABELS = {
  with_checker: "With the checker for approval",
  // The agreement flow (src/utils/sanctionAgreement.js): approved, then the customer's signature and the pledge.
  agreement_to_sign: "Approved: your loan agreement is ready to sign",
  pledging: "Agreement signed: your securities are being pledged",
  activating: "Securities pledged: your loan is being activated",
  returned_to_maker: "Returned to your relationship manager for correction",
  approved: "Approved",
  disbursed: "Amount disbursed",
  settled: "Settled",
  not_approved: "Not approved",
};
export const STEP_LABELS = {
  raised: "Raised by your relationship manager",
  with_checker: "Sent to the checker for approval",
  resubmitted: "Updated and sent to the checker again",
  returned_to_maker: "Returned to your relationship manager for correction",
  approved: "Approved",
  agreement_offered: "Approved: loan agreement sent to you to sign",
  agreement_signed: "Loan agreement signed",
  pledged: "Securities pledged",
  not_approved: "Not approved",
  disbursed: "Amount disbursed",
  settled: "Settled",
};
const step = (key, on) => ({ key, label: STEP_LABELS[key], on: on || "" });
/* Only a later day counts as a change after creation: SAP may stamp the row again as it saves it. */
const laterDay = (changed, created) => !!changed && !!created && changed > created;

/* A sanction's stage and its steps, from the workspace's application (applicationFromSap). */
export function sanctionStages(p) {
  const created = p.createdAt || p.proposalDate || "";
  const steps = [step("raised", created), step("with_checker", created)];
  let stage = "with_checker";
  // The agreement flow's steps, as far as the application got (SancStage and its dates on T001).
  if (p.checkerApprovedOn) steps.push(step("agreement_offered", p.checkerApprovedOn));
  if (p.agreementSignedOn) steps.push(step("agreement_signed", p.agreementSignedOn));
  if (p.pledgedOn) steps.push(step("pledged", p.pledgedOn));
  if (p.stage === AGREEMENT_STAGE) {
    stage = { [SANC_STAGE.offered]: "agreement_to_sign", [SANC_STAGE.signed]: "pledging", [SANC_STAGE.pledged]: "activating" }[p.sancStage] || "with_checker";
  } else if (p.stage === APPROVED_STAGE) {
    stage = "approved";
    steps.push(step("approved", p.approvedOn));
  } else if (p.stage === REJECTED_STAGE) {
    stage = "not_approved";
    steps.push(step("not_approved", p.rejectedOn));
  } else if (p.returned) {
    stage = "returned_to_maker";
    steps.push(step("returned_to_maker", p.returnedOn));
  } else if (laterDay(p.changedOn, created)) {
    steps.push(step("resubmitted", p.changedOn));
  }
  return { stage, stageLabel: STAGE_LABELS[stage], stageHistory: steps };
}

/* A drawdown's stage and its steps, from the workspace's request (drawdownFromSap) and its deal's progress. */
export function drawdownStages(r, deal) {
  const created = r.createdAt || "";
  const steps = [step("raised", created), step("with_checker", created)];
  let stage = "with_checker";
  if (r.status === "Rejected") {
    stage = "not_approved";
    steps.push(step("not_approved", r.decidedOn));
  } else if (r.status === "Approved") {
    stage = "approved";
    steps.push(step("approved", r.decidedOn));
    if (deal?.disbursed) {
      stage = "disbursed";
      steps.push(step("disbursed", deal.disbursedOn));
    }
    if (deal?.settled) {
      stage = "settled";
      steps.push(step("settled", deal.settledOn));
    }
  } else if (r.status !== "Pending") {
    // SAP's Reversed: sent back to the maker for correction.
    stage = "returned_to_maker";
    steps.push(step("returned_to_maker", r.decidedOn));
  } else if (laterDay(r.decidedOn, created)) {
    steps.push(step("resubmitted", r.decidedOn));
  }
  return { stage, stageLabel: STAGE_LABELS[stage], stageHistory: steps };
}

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
    const settled = disbursed && rows.every(posted) && lastDue <= today;
    // When: the paid-out flow's date (the earliest, when there are several), and the last due date once settled.
    const disbursedOn = disbursed ? paidOut.map((f) => text(f.FinTransFlowPaymentDueDate)).filter(Boolean).sort()[0] || "" : "";
    progress.set(deal, { disbursed, settled, disbursedOn, settledOn: settled ? lastDue : "" });
  }
  return progress;
}

/*
 * Each posted flow's SAP invoice number and date, from the register (ZFS_LAS_WEB_T010, the service "lasInvoice"), so
 * the customer sees the very reference the Invoicing screen and the invoice email carry (human, 2026-11-19: "maintain
 * the same invoice reference"). A register that is not configured or cannot be read leaves the rows without a number,
 * as before: the invoices still show, and the PDF says it has none.
 */
async function numberInvoices(rows, companyCode, portalId) {
  const register = optionalService("lasInvoice");
  if (!register || !rows.length) return;
  const days = rows.map((r) => r.dueDate).sort();
  try {
    const held = await readInvoiceRegister(register, { companyCode, dueFrom: days[0], dueTo: days.at(-1) });
    for (const r of rows) {
      const row = held.get(invoiceKeyOf(r));
      if (row) Object.assign(r, { invoiceNo: text(row.InvoiceNo), invoiceDate: text(row.InvoiceDate) });
    }
  } catch (e) {
    console.error(`CUSTOMER_JOURNEY_INVOICE_NUMBERS_FAILED portal=${portalId}: ${e.message}`);
  }
}

/*
 * The penal charges on a customer's Due invoices, as the bill LAS emails carries them (calculated, never posted): per deal and due month,
 * to that month's end, on the deal's earliest row of the month (invoice-report.mjs addPenal), so the portal's invoice and PDF show them too.
 * Dues are read once. A failure leaves the invoices without penal, as before.
 */
async function penalOnInvoices(posted, { s, types, companyCode }) {
  const allocation = optionalService("lasAllocation");
  const dues = posted.filter((r) => r.kind === "Due");
  if (!allocation || !dues.length) return;
  try {
    const flows = await readAll(allocation, ALLOCATION_SET, "", "dues");
    const months = new Map();
    for (const r of dues) {
      const m = String(r.dueDate || "").slice(0, 7);
      if (m) months.set(m, [...(months.get(m) || []), r]);
    }
    for (const [m, rows] of months) await addPenal(rows, { s, types, allocation, companyCode, keyDate: monthEndOf(`${m}-01`), readDues: async () => flows });
  } catch (e) {
    console.error(`CUSTOMER_JOURNEY_PENAL_FAILED: ${e.message}`);
  }
}

/*
 * The customer's loans as SAP holds them now: { partner, proposals, requests, deals, invoices }
 * where deals is the progress by deal and invoices the posted invoice groups ({ key, rows }), or
 * null when the flows could not be read (the sanctions and drawdowns still show).
 */
/* One application as the workspace holds it (the proposal with its stage and approval day), found by its company code and SAP serial
   alone, or null: for the SAP event path, which knows the application from the event and not the customer's portal number. */
export async function readProposalByKey(companyCode, srNo) {
  const applications = await readSanctionRowsWithCollateral(sapService("lasSanction"));
  const s = workspaceFromSap({ applications, drawdowns: [] });
  return s.proposals.find((p) => text(p.companyCode) === text(companyCode) && unpadded(p.sapSrNo) === unpadded(srNo)) || null;
}

export async function readCustomerLoans(portalId) {
  const partner = await findSapCustomerForApplication(portalId);
  if (!partner) return null;
  return readCustomerLoansOf(partner, { portalId });
}

/*
 * The customer's loans for a partner number. `invoices: false` skips the invoice numbering, which writes to SAP,
 * for callers that need only the deals' progress. `flowsRead` says whether SAP's deal flows came back: when false,
 * the deals' progress is not to be trusted.
 */
export async function readCustomerLoansOf(partner, { portalId = "", invoices: withInvoices = true } = {}) {
  const bp = unpadded(partner);
  const [applications, drawdowns] = await Promise.all([
    readSanctionRowsWithCollateral(sapService("lasSanction")),
    readAll(sapService("lasDrawdown"), LAS_DRAWDOWN_SET, "", "drawdown list"),
  ]);
  const s = workspaceFromSap({ applications, drawdowns });
  s.proposals = s.proposals.filter((p) => unpadded(p.partner) === bp);
  // When SAP last changed each of them (the workspace keeps it only for a decided one): a pending
  // application changed on a later day than it was raised was updated and sent to the checker again.
  for (const p of s.proposals) {
    const row = applications.find((a) => text(a.CompanyCode) === p.companyCode && text(a.SrNo) === p.sapSrNo);
    p.changedOn = row ? sapStamp(row.ChangedDate, row.ChangedTime).date : "";
  }
  const own = new Set(s.proposals.map((p) => p.id));
  s.requests = s.requests.filter((r) => own.has(r.proposalId));

  let deals = new Map(),
    invoices = [];
  const companies = [...new Set(s.proposals.map((p) => p.companyCode))];
  let flowsRead = false;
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
      if (withInvoices) {
        await numberInvoices(posted, companyCode, portalId);
        await penalOnInvoices(posted, { s, types, companyCode });
        invoices.push(...groupsOf(posted, invoiceKey));
      }
    }
    flowsRead = true;
  } catch (e) {
    console.error(`CUSTOMER_JOURNEY_FLOWS_FAILED portal=${portalId}: ${e.message}`);
    invoices = null;
  }
  // Whether the customer's own rows came with their T003 collateral lines (customer-collateral.mjs).
  const collateral = collateralRead(applications.filter((a) => unpadded(a.CustomerCode) === bp));
  return { partner: bp, proposals: s.proposals, requests: s.requests, products: s.products, deals, invoices, collateralRead: collateral, flowsRead };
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
    ...sanctionStages(p),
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
    ...drawdownStages(r, deal),
  };
};

/*
 * Whether any of a customer's drawdowns is disbursed or settled, by partner number: the journey's own rule (drawdownOf).
 * A customer with no drawdowns is not disbursed, and no flow is read for one. Throws when the drawdowns' flows cannot be
 * read, so a caller never takes a failed read for "nothing disbursed".
 */
export async function customerDisbursed(partner) {
  if (!unpadded(partner)) return false;
  const loans = await readCustomerLoansOf(partner, { invoices: false });
  if (!loans.requests.length) return false;
  if (!loans.flowsRead) throw new Error("the drawdowns' disbursement flows could not be read from SAP");
  return loans.requests.some((r) => ["disbursed", "settled"].includes(drawdownOf(loans, r).status));
}

const paise = (v) => Math.round((Number(v) || 0) * 100);

/*
 * Where an invoice stands with the customer's dues (T008, `dues` as customer-finance.mjs dueRow gives them): paid
 * (nothing left on any of its flows), overdue (something left past its date), partially paid, else issued. Matched
 * by deal, flow type (a fee's GST flows too) and due date, never by amount. Without the dues, or with none matching
 * (a fee the disbursement settled itself), it is simply issued: LAS says nothing it cannot read.
 */
export function invoiceStatus(rows, dues, today) {
  if (!dues) return "issued";
  const lines = dues.filter((d) =>
    rows.some(
      (r) =>
        d.companyCode === text(r.companyCode) &&
        unpadded(d.disbursementNo) === unpadded(r.disbursementNo) &&
        [r.flowType, ...(r.gstFlows || []).map((g) => g.flowType)].includes(d.flowType) &&
        (d.payDate === r.dueDate || d.dueDate === r.dueDate),
    ),
  );
  if (!lines.length) return "issued";
  const open = lines.filter((d) => paise(d.remaining) > 0);
  if (!open.length) return "paid";
  if (open.some((d) => d.dueDate && d.dueDate < today)) return "overdue";
  return lines.some((d) => paise(d.remaining) < paise(d.flowAmount)) ? "partially_paid" : "issued";
}

const invoiceOf = ({ key, rows }, { dues = null, today = localStamp().date } = {}) => {
  const r0 = rows[0];
  const due = r0.kind === "Due";
  return {
    id: invoiceId(key),
    // SAP's number for it (the register), the reference the customer's invoice email and PDF carry; "" until SAP has one.
    invoiceNo: rows.map((r) => r.invoiceNo).find(Boolean) || "",
    invoiceDate: rows.map((r) => r.invoiceDate).find(Boolean) || "",
    kind: due ? "Dues" : "Charges",
    title: due ? `Dues for ${monthLabel(r0.dueDate)}` : r0.flowName || "Charges",
    month: monthOf(r0.dueDate),
    dueDate: rows.map((r) => r.dueDate).sort().at(-1) || "",
    amount: totalOf(rows),
    // The flows behind it (LAS's Invoicing report counts them beside the invoices and their amount): the portal's Dashboard shows the same three figures.
    flows: rows.length,
    currency: r0.currency || "INR",
    status: invoiceStatus(rows, dues, today),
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
export async function customerJourney(portalId, deps = {}) {
  const loans = await readCustomerLoans(portalId);
  if (!loans) return { onboarded: false, steps: [], sanctions: [], drawdowns: [], invoices: [], refunds: [], invoicesAvailable: true, ...NO_COLLATERAL() };
  // The collateral (customer-collateral.mjs): a failure there never fails the journey.
  const c = await customerCollateral(loans.proposals, { read: loans.collateralRead }, deps).catch((e) => {
    console.error(`CUSTOMER_COLLATERAL_FAILED portal=${portalId}: ${e.message}`);
    return { collateralOf: () => [], ...NO_COLLATERAL(false) };
  });
  // Each sanction's security pledge, from TPI's records through LAS's own pledging logic (customer-pledge.mjs); TPI unreadable never fails the journey.
  const tpi = await readTpiPledging(deps);
  // Each sanction's and drawdown's Fees & Charges, the maker's own rows in SAP's fee register (customer-fees.mjs); unreadable never fails the journey.
  const fees = await readCustomerFees(loans, deps);
  const sanctions = loans.proposals.map((p) => ({ ...sanctionOf(loans, p), collateral: c.collateralOf(p), pledge: pledgeOf(p, tpi), fees: fees.of("sanction", p.sapSrNo), feesAvailable: fees.available })).sort((a, b) => b.appliedOn.localeCompare(a.appliedOn));
  const drawdowns = loans.requests.map((r) => ({ ...drawdownOf(loans, r), fees: fees.of("drawdown", r.sapSrNo), feesAvailable: fees.available })).sort((a, b) => b.requestedOn.localeCompare(a.requestedOn));
  const invoices = (loans.invoices || []).map((g) => invoiceOf(g)).sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  return {
    onboarded: true,
    customerNo: loans.partner,
    customerName: loans.proposals.find((p) => p.partnerDesc)?.partnerDesc || "",
    steps: journeySteps({ sanctions, drawdowns, invoices: loans.invoices && invoices }),
    sanctions,
    drawdowns,
    invoices,
    invoicesAvailable: loans.invoices !== null,
    collateralSummary: c.collateralSummary,
    collateralAvailable: c.collateralAvailable,
    collateralRequests: c.collateralRequests,
    refunds: await refundsOf(loans.partner),
  };
}

/*
 * GET invoices: the customer's LAS invoices for the portal's Invoice screen (human, 2026-11-19): what the journey
 * lists, with each one's payment status read from the dues. Lighter than the journey (no collateral, no memos);
 * `statusAvailable` false says the dues could not be read, so every status is just "issued".
 */
export async function customerInvoices(portalId) {
  const loans = await readCustomerLoans(portalId);
  if (!loans) return { onboarded: false, invoices: [], invoicesAvailable: true, statusAvailable: true };
  let dues = null;
  if (loans.invoices?.length)
    try {
      const rows = await readAll(sapService("lasAllocation"), ALLOCATION_SET, "", "dues");
      dues = rows.filter((r) => unpadded(r.Zcustomer) === loans.partner).map(dueRow);
    } catch (e) {
      console.error(`CUSTOMER_INVOICES_DUES_FAILED portal=${portalId}: ${e.message}`);
    }
  const today = localStamp().date;
  const invoices = (loans.invoices || []).map((g) => invoiceOf(g, { dues, today })).sort((a, b) => b.dueDate.localeCompare(a.dueDate) || b.id.localeCompare(a.id));
  return { onboarded: true, customerNo: loans.partner, invoices, invoicesAvailable: loans.invoices !== null, statusAvailable: !loans.invoices?.length || dues !== null };
}

export const DOCUMENT_KINDS = ["sanction", "drawdown", "invoice", "refund"];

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
  // A refund's Refund Details, by its RF- reference (refund-documents.mjs; the refund is the customer's own).
  if (kind === "refund") return await refundDocumentOf(loans.partner, id);
  if (kind === "invoice") {
    const inv = (loans.invoices || []).find((x) => invoiceId(x.key) === id);
    if (!inv) return null;
    const r0 = inv.rows[0];
    // The address and GSTIN from SAP; without them the invoice still carries the name.
    const c = await readCustomerDetails(sapService("bp"), loans.partner).catch(() => ({}));
    const bytes = invoicePdf({
      date: today,
      invoiceNo: inv.rows.map((r) => r.invoiceNo).find(Boolean) || "",
      currency: r0.currency || "INR",
      customer: { ...c, partner: c.partner || loans.partner, name: c.name || r0.customerName },
      lines: invoiceLines(inv.rows),
    });
    return { fileName: invoiceFileName(loans.partner, { kind: r0.kind, month: monthOf(r0.dueDate), flowType: r0.flowType }), bytes };
  }
  return null;
}
