/*
 * The workspace, read from SAP on every request. LAS keeps no data of its own (human,
 * 2026-10-14): no database, nothing stored between requests. Each read builds the
 * workspace the business rules and screens work on from SAP alone:
 *
 *   applications    ZFS_LAS_WEB_T001 (LasSanction) with its collateral lines
 *                   (ZFS_LAS_WEB_T003, _Collateral); the security names from the
 *                   collateral master (ZFS_SD_TRMSECCLASS)
 *   drawdowns       LasDrawdown (ZFS_SD_LASDRAWDOWN): pending until SAP holds its TRM
 *                   deal (TransactionNo), approved once it does
 *   loans           one per approved drawdown, its principal what is still owed on it: its
 *                   amount less the principal SAP's dues (ZFS_LAS_WEB_T008) show repaid
 *   customers       SAP's business partners (businessPartnerSet)
 *   receipts        ZFS_LAS_WEB_T007 (LasWebReceipt, ZAPI_FS_LAS_WEB_T007_O4), joined to
 *                   the application of their sanction and the drawdown of their TRM deal;
 *                   their allocations are the ZFS_LAS_WEB_T008 flows (AllocationItem) whose
 *                   latest allocation names them (ZrecNo): T008 keeps only the latest one;
 *                   what each receipt itself paid, due by due, is its allocation history
 *                   (ZFS_LAS_WEB_T013, LasAllocationHistory)
 *
 * Everything else (pledges, allocations, invoices, margin calls, journals, the audit
 * trail…) has no SAP service yet, so it is empty. When SAP cannot be reached (FortiVPN
 * down), there is nothing to show and the request fails with that reason.
 *
 * An action works on this workspace and writes only to SAP (prepareCommand); its change
 * to the workspace itself is discarded, and the next read shows what SAP now holds.
 */
import { productOfLoanType } from "../../src/utils/productTypes.js";
import { productOfDrawdownType } from "../../src/utils/productTypes.js";
import { lasStatusLabel } from "../../src/utils/lasStatus.js";
import { AGREEMENT_STAGE, inAgreement } from "../../src/utils/sanctionAgreement.js";
import { DomainError } from "../services/index.mjs";
import { round } from "../services/validation.mjs";
import { CALC_METHODS, DRAWDOWN_FREQUENCIES, INTEREST_CATEGORIES, MONTH_END, REPAYMENT_FREQUENCIES, REPAYMENT_TYPES } from "../services/commands/loans.mjs";
import { optionalSapService, sapService } from "../integrations/sap/customer.mjs";
import { readClosures } from "../integrations/sap/loan-closure.mjs";
import { stageWithClosure } from "../services/closure.mjs";
import { LAS_DRAWDOWN_SET, repaymentFreqPropertyOf, repaymentTypePropertyOf } from "../integrations/sap/drawdown.mjs";
import {
  APPROVED_STATUS,
  CREATE_STATUS,
  REJECTED_STATUS,
  RETURNED_STATUS,
  readLasSanctionRows,
  remarksPropertyOf,
  sapStamp,
} from "../integrations/sap/loan-sanction.mjs";
import { lasSancService, readBusinessPartners } from "../integrations/sap/lookups.mjs";
import { ALLOCATION_HISTORY_SET, ALLOCATION_SET, flowBalance, flowRemaining } from "../integrations/sap/allocation.mjs";
import { DUES_FLOWS, INTEREST_FLOW, RECIEPT_FLOWS } from "../integrations/sap/invoice-report.mjs";
import { readReceiptRows, receiptFromSap } from "../integrations/sap/receipt.mjs";
import { BELONGS_TO, feeFromSap, readFeeRows } from "../integrations/sap/fee-register.mjs";
import { readAll, readCollateralMaster } from "../integrations/sap/security-class.mjs";
import { seed } from "./seed.mjs";
import { cachedWorkspace } from "./workspace-cache.mjs";
import { sentToCheckerIds } from "../services/sent-to-checker.mjs";

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const text = (v) => String(v ?? "").trim();
const amount = (v) => (v == null || v === "" ? null : Number(v));
/* Whole months from the start to the end date (the application's tenure). */
function months(start, end) {
  if (!start || !end) return null;
  const [a, b] = [new Date(start), new Date(end)];
  return Math.max(1, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth());
}

/* SAP's status → LAS's stage: pending (01) is a saved application, which the maker may
   still delete and the checker approves; approved is an active facility; rejected and
   returned are as SAP says. */
const STAGE = { [APPROVED_STATUS]: 80, [REJECTED_STATUS]: 99, [RETURNED_STATUS]: 10 };

/* One ZFS_LAS_WEB_T001 row (with _Collateral) → the application the rules work on. */
export function applicationFromSap(r, { securityOf = () => undefined, customerOf = () => undefined, remarksProperty = "" } = {}) {
  const status = text(r.Status);
  /* The agreement stage (ZFS_LAS_WEB_T001 SancStage, src/utils/sanctionAgreement.js): approved by the
     checker, still Status 01, waiting for the customer's signature, the pledge or the facility. */
  const sancStage = text(r.SancStage);
  const agreement = status === CREATE_STATUS && inAgreement(sancStage);
  const created = sapStamp(r.CreatedDate, r.CreatedTime),
    changed = sapStamp(r.ChangedDate, r.ChangedTime);
  const lines = (Array.isArray(r._Collateral) ? r._Collateral : []).map((c) => {
    const m = securityOf(text(c.Security));
    const quantity = Number(c.Quantity) || 0,
      unitValue = amount(c.CollateralValue);
    return {
      // SAP's line number (T003 line_no, the service's LineNum, key since 2026-11-12), "" before the service has it.
      lineNo: text(c.LineNum ?? c.LineNo),
      securityClass: text(c.Security),
      securityId: text(c.Security),
      entitySet: m?.entitySet || "",
      productType: m?.productType || "",
      name: m?.longName || text(c.Security),
      isin: m?.isin || "",
      quantity,
      unitValue,
      value: unitValue == null ? null : round(quantity * unitValue),
      ltvPercent: amount(c.LtvPct),
      maxLoanAmount: amount(c.MaxLoanAmount),
      // The purchase security deal SAP recorded on the line at sanction approval.
      transaction: text(c.PurTransaction),
    };
  });
  /* Collateral a maker added to an approved sanction (human, 2026-11-04): SAP's T003 line has no
     purchase deal until the checker approves the addition (collateral-addition.controller.mjs).
     Only on a sanction whose other lines have theirs: one approved before purchase deals were
     recorded has none at all, and every line of it counts. Pending lines count nowhere (value,
     eligibility, monitoring) until approved. */
  const additions = status === APPROVED_STATUS && lines.some((l) => l.transaction) ? lines.filter((l) => !l.transaction) : [];
  const held = additions.length ? lines.filter((l) => l.transaction) : lines;
  const partner = text(r.CustomerCode);
  const requested = amount(r.RequestedAmount) ?? 0;
  return {
    id: `${text(r.CompanyCode)}/${text(r.SrNo)}`,
    sapSrNo: text(r.SrNo),
    companyCode: text(r.CompanyCode),
    customerId: customerOf(partner)?.id || partner,
    partner,
    partnerDesc: text(r.CustomerName),
    customerType: text(r.CustomerType),
    // The product its LoanType names (src/utils/productTypes.js, human 2026-11-12): 20A Regular,
    // 20B Tranche, 20C Term Loan; a legacy LAS (or none) is a Term Loan.
    productId: (productOfLoanType(r.LoanType) || productOfLoanType("LAS")).productId,
    loanType: text(r.LoanType),
    requested,
    sanction: requested,
    stage: agreement ? AGREEMENT_STAGE : (STAGE[status] ?? 10),
    returned: status === RETURNED_STATUS,
    rate: null,
    tenure: months(r.StartDate, r.EndDate),
    proposalDate: r.ProposalDate || "",
    startDate: r.StartDate || "",
    endDate: r.EndDate || "",
    currency: text(r.Currency) || "INR",
    penalCharges: amount(r.PenalInterest),
    collateralValue: amount(r.CollateralValue),
    ltvPercent: amount(r.LtvPct),
    maxLoanAmount: amount(r.MaxLoanAmount),
    collateralLines: held,
    pendingCollateralLines: additions,
    securityDeals: lines.filter((l) => l.transaction).map((l) => ({ securityClass: l.securityClass, number: l.transaction })),
    sanctionNo: text(r.SanctionNo),
    createdAt: created.date,
    createdTime: created.time,
    createdBy: text(r.CreatedBy),
    // Who approved is not in SAP (one technical user makes every change): only when.
    approvedBy: status === APPROVED_STATUS ? text(r.ChangedBy) || "SAP" : null,
    approvedOn: status === APPROVED_STATUS ? changed.date || null : null,
    // A rejection or return: when SAP set it, and the checker's remarks once SAP keeps them
    // (lasSanctionRemarks). Who decided is not in SAP either.
    ...(status === REJECTED_STATUS && { rejectedOn: changed.date || null, rejectionReason: remarksProperty ? text(r[remarksProperty]) : "" }),
    ...(status === RETURNED_STATUS && { returnedOn: changed.date || null, returnReason: remarksProperty ? text(r[remarksProperty]) : "" }),
    feePaid: status === APPROVED_STATUS,
    agreement: status === APPROVED_STATUS,
    // The agreement flow (blank before it, and while SAP has no SancStage).
    sancStage,
    checkerApprovedBy: text(r.CheckerApprovedBy),
    checkerApprovedOn: r.CheckerApprovedOn || "",
    agreementSignedOn: r.AgreementSignedOn || "",
    pledgedOn: r.PledgedOn || "",
  };
}

/* One LasDrawdown row → the drawdown request the rules work on, on the application
   whose facility (SanctionNo) it draws. Approved once SAP holds its TRM deal.
   `repaymentTypeProperty` / `repaymentFreqProperty`: LasDrawdown's Principal Repayment Type and
   Frequency fields (lasDrawdown.defaults). */
export function drawdownFromSap(d, proposals, { repaymentTypeProperty = "", repaymentFreqProperty = "" } = {}) {
  const companyCode = text(d.CompanyCode),
    sanctionNo = text(d.SanctionNo);
  const p = proposals.find((x) => x.companyCode === companyCode && x.sanctionNo && x.sanctionNo === sanctionNo);
  const created = sapStamp(d.CreatedDate, d.CreatedTime),
    changed = sapStamp(d.ChangedDate, d.ChangedTime);
  const transactionNo = text(d.TransactionNo);
  return {
    id: `${companyCode}/${text(d.SrNo)}`,
    type: "Drawdown",
    proposalId: p?.id || "",
    sanctionNo: unpadded(sanctionNo),
    amount: Number(d.DrawdownAmount) || 0,
    terms: {
      startDate: d.StartDate || "",
      endDate: d.EndDate || "",
      productType: text(d.ProductType),
      // The Product Type by SAP's code (23A / 23E / 23F, human 2026-11-13): the drawdown rules need it.
      ...(productOfDrawdownType(d.ProductType) && { drawdownProduct: productOfDrawdownType(d.ProductType).key }),
      interestCategory: INTEREST_CATEGORIES[text(d.InterestCategory)] || text(d.InterestCategory),
      rate: amount(d.InterestRate),
      frequency: DRAWDOWN_FREQUENCIES[text(d.InterestFrequency)] || text(d.InterestFrequency),
      interestCalc: CALC_METHODS[text(d.InterestCalculationMethod)] || text(d.InterestCalculationMethod),
      monthEnd: MONTH_END[text(d.MonthEnd)] || text(d.MonthEnd),
      ...(repaymentTypeProperty && { repaymentType: REPAYMENT_TYPES[text(d[repaymentTypeProperty])] || text(d[repaymentTypeProperty]) }),
      // Blank (Bullet, User Defined, or a row from before the field) is left out.
      ...(repaymentFreqProperty && text(d[repaymentFreqProperty]) && { repaymentFreq: REPAYMENT_FREQUENCIES[text(d[repaymentFreqProperty])] || text(d[repaymentFreqProperty]) }),
    },
    fees: [],
    sapSrNo: text(d.SrNo),
    // SAP's Status (since 2026-10-19): 03 Rejected, 04 Reversed (src/utils/lasStatus.js); Approved once SAP holds the
    // TRM deal; rows from before Status was added are blank and go by the deal alone.
    status: [REJECTED_STATUS, RETURNED_STATUS].includes(text(d.Status)) ? lasStatusLabel(d.Status) : transactionNo ? "Approved" : "Pending",
    ...(transactionNo && { sapInstrument: { number: transactionNo, companyCode } }),
    createdAt: created.date,
    createdBy: text(d.CreatedBy),
    // When the row last changed: for a decided drawdown, when it was decided (the bell's date).
    decidedOn: changed.date || "",
    // The checker's Reject reason, as SAP's LasDrawdown keeps it (Remark, 2026-10-19).
    ...(text(d.Remark) && { reason: text(d.Remark) }),
  };
}

/*
 * Which T008 rows the workspace (and so Loan Closure) reads as settled (human, 2026-12-10): a receipt flow
 * (1108 prepayment, 1110) is marked by its assignment Zuonr (LASPP + the Prepayment No.: SAP leaves its
 * ZrecNo at 0, and ZrecNo holds 8 characters, too few for the Prepayment No.); every other flow by the
 * receipt that paid it, ZrecNo.
 */
const receiptFlowIs = RECIEPT_FLOWS.map((f) => `Zflow eq '${f}'`).join(" or ");
export const ALLOCATED_FLOWS_FILTER = `(ZrecNo ne '0' and not (${receiptFlowIs})) or (Zuonr ne '' and (${receiptFlowIs}))`;

/* The principal flows of SAP's dues (T008): every due flow but interest. */
const PRINCIPAL_FLOWS = DUES_FLOWS.filter((f) => f !== INTEREST_FLOW);

/*
 * The loans the rules value a facility by: one per approved drawdown, on that drawdown's own
 * terms, as SAP holds each drawdown as its own TRM deal (human, 2026-10-30). Its principal is
 * what is still owed on it (human, 2026-11-04: "the amount that is being balance from the
 * particular drawdown and not the entire drawdown amount"): the drawdown amount less what its
 * principal dues (`dues`, T008 rows as allocationFromSap reads them, matched by company code and
 * TRM deal) have been paid. The facility's Utilised is the total of these (valuation.mjs).
 */
export const loansFromDrawdowns = (requests, dues = []) =>
  requests
    .filter((r) => r.status === "Approved" && r.proposalId)
    .map((r) => {
      const deal = unpadded(r.sapInstrument?.number),
        code = r.sapInstrument?.companyCode || "";
      const ofDeal = (d) => d.disbursementNo === deal && (!code || !d.companyCode || d.companyCode === code);
      // A principal due is repaid by what its receipts paid (flow amount less what remains); a receipt flow (1108 prepayment,
      // 1110) is itself the money repaid, so its whole amount counts, with or without a T008 allocation.
      const repaid = deal
        ? dues.filter((d) => ofDeal(d) && PRINCIPAL_FLOWS.includes(d.flowType)).reduce((a, d) => a + Math.max(0, d.flowAmount - d.remaining), 0) +
          dues.filter((d) => ofDeal(d) && RECIEPT_FLOWS.includes(d.flowType)).reduce((a, d) => a + Math.max(0, d.flowAmount), 0)
        : 0;
      return { r, principal: round(Math.max(0, r.amount - repaid)) };
    })
    .map(({ r, principal }) => ({
      id: `LOAN/${r.id}`,
      proposalId: r.proposalId,
      principal,
      original: round(r.amount),
      interest: 0,
      accrued: 0,
      status: "Active",
      dpd: 0,
      createdAt: r.createdAt,
      disbursedAt: r.createdAt,
      lastAccrued: r.createdAt,
      maturity: r.terms.endDate,
      requestId: r.id,
      sapTransaction: r.sapInstrument?.number || "",
      startDate: r.terms.startDate,
      productType: r.terms.productType,
      rate: r.terms.rate,
      interestCategory: r.terms.interestCategory,
      frequency: r.terms.frequency,
      interestCalc: r.terms.interestCalc,
      monthEnd: r.terms.monthEnd,
    }));

/* SAP's business partners as the customers the screens list. */
export const customersFromPartners = (partners) =>
  partners.map((bp) => ({
    id: bp.partner,
    name: bp.name || bp.partner,
    type: bp.customerType === "Individual" ? "Individual" : "Corporate",
    sapCustomer: bp.partner,
    status: "Ops approved",
    customerCode: "",
    dedupe: "",
    documents: [],
    pan: "",
    email: "",
    phone: "",
    address: "",
    createdBy: "",
    createdAt: "",
  }));

/* One allocated T008 flow → the receipt's allocation line: ZaAmt is everything allocated
   to the flow so far, what remains Zamt − ZaAmt and the signed balance ZaAmt − Zamt
   (allocation.mjs: positive is an advance held on the due); the receipt it names (ZrecNo) is
   the latest that paid it. */
export const allocationFromSap = (f) => ({
  type: text(f.ZflowDesc) || text(f.Zflow),
  flowType: text(f.Zflow),
  flowName: text(f.ZflowDesc),
  reference: `${unpadded(f.ZdisburseRfha)} / ${text(f.ZtransFlow)}`,
  companyCode: text(f.Zbukrs),
  customer: unpadded(f.Zcustomer),
  sanctionNo: unpadded(f.ZsanctionNo),
  disbursementNo: unpadded(f.ZdisburseRfha),
  payDate: f.ZpayDate || "",
  dueDate: f.ZdueDate || f.ZpayDate || "",
  flowAmount: Number(f.Zamt) || 0,
  amount: Number(f.ZaAmt) || 0,
  remaining: flowRemaining(f) / 100,
  balance: flowBalance(f) / 100,
  date: f.ZallocDate || "",
  by: text(f.ChangedBy).toLowerCase(),
  on: f.ChangedDate || "",
});

/* One T013 row → a line of what a receipt paid: the due (its disbursement, pay date and flow
   type), this receipt's amount on it, and SAP's Allocation No. and date. */
export const allocationHistoryFromSap = (h) => ({
  companyCode: text(h.Zbukrs),
  receiptNo: unpadded(h.ReceiptID),
  allocationNo: unpadded(h.ZallcNo),
  date: h.ZallcDate || "",
  sanctionNo: unpadded(h.ZsancNo),
  disbursementNo: unpadded(h.ZdisbNo),
  payDate: h.ZpayDate || "",
  flowType: text(h.Zflow),
  amount: Number(h.ZaAmt) || 0,
  currency: text(h.Currency) || "INR",
  documentNo: unpadded(h.ZdocNo),
  by: text(h.CreatedBy).toLowerCase(),
  on: h.CreatedDate || "",
});

/* The workspace, from SAP rows already read (the pure half, for the tests). `history` is null
   when SAP's allocation history could not be read: then no receipt claims to have none. */
export function workspaceFromSap({ applications = [], drawdowns = [], partners = [], securities = [], receipts = [], allocations = [], fees = [], history = null, closures = [], remarksProperty = "", repaymentTypeProperty = "", repaymentFreqProperty = "", sent = [] }) {
  const s = seed();
  const security = new Map(securities.map((m) => [text(m.securityClass), m]));
  s.customers = customersFromPartners(partners);
  const customer = new Map(s.customers.map((c) => [unpadded(c.sapCustomer), c]));
  s.proposals = applications.map((r) =>
    applicationFromSap(r, { securityOf: (k) => security.get(k), customerOf: (bp) => customer.get(unpadded(bp)), remarksProperty }),
  );
  // Loan closures (closure.mjs): an approved, unfinished one makes its facility Closing (85), a finished one Closed (90).
  s.closures = closures;
  for (const p of s.proposals) p.stage = stageWithClosure(p, s.closures);
  /* The maker's send to the checker (services/sent-to-checker.mjs, 2026-11-23): SAP keeps the application pending, so
     LAS shows it at sanction approval (stage 30) until the checker decides it. A returned one is the maker's, not sent. */
  const sentIds = new Set(sent);
  for (const p of s.proposals) if (sentIds.has(p.id) && [10, 20].includes(p.stage) && !p.returned) p.stage = 30;
  s.requests = drawdowns.map((d) => drawdownFromSap(d, s.proposals, { repaymentTypeProperty, repaymentFreqProperty }));
  // The maker's Fee/Charges (ZFS_LAS_WEB_T005), by the request's own number (fee-register.mjs).
  const feeRows = fees.map(feeFromSap);
  for (const p of s.proposals) p.fees = feeRows.filter((f) => f.belongsTo === BELONGS_TO.sanction && f.srNo === p.sapSrNo);
  for (const r of s.requests) r.fees = feeRows.filter((f) => f.belongsTo === BELONGS_TO.drawdown && f.srNo === r.sapSrNo);
  s.loans = loansFromDrawdowns(s.requests, allocations.map(allocationFromSap));
  // Newest receipt first: SAP numbers them in order.
  s.receipts = receipts
    .map((r) => receiptFromSap(r, s))
    .sort((a, b) => b.srNo.localeCompare(a.srNo));
  // A history line's due, as T008 holds it now: its name, scheduled amount and what is left.
  const dues = allocations.map(allocationFromSap);
  const dueOf = (h) =>
    dues.find((d) => d.companyCode === h.companyCode && d.disbursementNo === h.disbursementNo && d.payDate === h.payDate && d.flowType === h.flowType);
  const lines = history && history.map(allocationHistoryFromSap);
  for (const r of s.receipts) {
    r.allocations = allocations
      .filter((f) => Number(text(f.ZrecNo)) > 0 && unpadded(f.ZrecNo) === unpadded(r.srNo) && text(f.Zbukrs) === r.companyCode)
      .map(allocationFromSap);
    if (r.allocations.length) {
      r.allocatedOn = r.allocations.map((a) => a.date).sort().at(-1) || "";
      r.allocatedBy = r.allocations.map((a) => a.by).find(Boolean) || "";
    }
    r.allocationHistory = lines
      ? lines
          .filter((h) => h.receiptNo === unpadded(r.srNo) && h.companyCode === r.companyCode)
          .map((h) => {
            const due = dueOf(h);
            return { ...h, flowName: due?.flowName || "", dueAmount: due ? due.flowAmount : null, dueBalance: due ? due.remaining : null };
          })
          .sort((a, b) => a.allocationNo.localeCompare(b.allocationNo) || a.payDate.localeCompare(b.payDate))
      : null;
    if (r.allocationHistory?.length) {
      r.allocatedOn = r.allocationHistory.map((h) => h.date).sort().at(-1) || r.allocatedOn;
      r.allocatedBy = r.allocationHistory.map((h) => h.by).find(Boolean) || r.allocatedBy;
    }
  }
  return s;
}

/* The workspace: read from SAP at most once per WORKSPACE_CACHE_MS, shared by every screen and job that asks at
   the same time, and dropped by any SAP write (workspace-cache.mjs). Each caller gets its own copy. */
export const loadWorkspace = () => cachedWorkspace(loadWorkspaceFromSap);

/* The workspace, read from SAP now. Every list is required but the security names. */
async function loadWorkspaceFromSap() {
  try {
    const partnersRead = readBusinessPartners(lasSancService());
    const closureService = optionalSapService("lasClosure");
    const [applications, drawdowns, partners, securities, receipts, allocations, fees, history, closures] = await Promise.all([
      readLasSanctionRows(sapService("lasSanction")),
      readAll(sapService("lasDrawdown"), LAS_DRAWDOWN_SET, "", "drawdown list"),
      partnersRead,
      // Only the security names: the lines carry their own figures. Not read: null, not [],
      // so a save that reuses sapRows.securities (customer.mjs) reads it itself.
      readCollateralMaster(null, sapService("trmSecClass"), lasSancService(), partnersRead).catch(() => null),
      // Required: the duplicate-UTR check and the four-eyes rule read the receipts.
      readReceiptRows(sapService("lasReceipt")),
      // Only the receipts' allocation lines: without them the receipts still show.
      // The flows a receipt was allocated to (ZrecNo set). Not ZaAmt: SAP refuses an amount in
      // a filter without its currency, and Zcurr is blank on every row.
      (async () => readAll(sapService("lasAllocation"), ALLOCATION_SET, `$filter=${encodeURIComponent(ALLOCATED_FLOWS_FILTER)}`, "allocation list"))().catch((e) => {
        console.error(`SAP_ALLOCATION_READ_FAILED ${e.message}`);
        return [];
      }),
      // The maker's Fee/Charges, posted at the checker's Approve. Required: an approval
      // without them would post no fee.
      readFeeRows(sapService("lasFee")),
      // What each receipt paid, due by due (T013). Without it the receipts still show, and say
      // their allocation could not be read.
      (async () => readAll(sapService("lasAllocationHistory"), ALLOCATION_HISTORY_SET, "", "allocation history"))().catch((e) => {
        console.error(`SAP_ALLOCATION_HISTORY_READ_FAILED ${e.message}`);
        return null;
      }),
      // The loan closures (closure table, once SAP publishes it): without the service, or when it cannot be
      // read, there are none and the screens show none, never a failure of the rest.
      closureService
        ? readClosures(closureService, sapStamp).catch((e) => {
            console.error(`SAP_CLOSURE_READ_FAILED ${e.message}`);
            return [];
          })
        : [],
    ]);
    const s = workspaceFromSap({ applications, drawdowns, partners, securities: securities ?? [], receipts, allocations, fees, history, closures, remarksProperty: remarksPropertyOf(sapService("lasSanction")), repaymentTypeProperty: repaymentTypePropertyOf(sapService("lasDrawdown")), repaymentFreqProperty: repaymentFreqPropertyOf(sapService("lasDrawdown")), sent: await sentToCheckerIds() });
    // SAP's rows as read, for a screen that shows them as they are (the Sanctions tab), and for
    // a command's SAP half, so it does not read them a second time (customer.mjs prepareCommand,
    // security-class.mjs); securities is null when it could not be read. Not enumerable, so
    // never sent with the workspace.
    Object.defineProperty(s, "sapRows", { value: { applications, drawdowns, partners, securities, receipts, allocations, fees, history } });
    return s;
  } catch (e) {
    throw new DomainError(
      // The cause first (VPN, SAP login, ...), as the client said it.
      `Could not read SAP, so there is nothing to show (LAS keeps no data of its own). ${e.message}`,
      e.status === 503 || e.status === 502 ? e.status : 503,
    );
  }
}
