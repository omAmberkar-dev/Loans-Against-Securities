/*
 * Command handlers for loan applications: creation, stage progression, rejection and
 * limit revisions.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import {
  check,
  date,
  find,
  id,
  kycDone,
  number,
  own,
  optionalText,
  text,
  today,
  localStamp,
} from "../validation.mjs";
import { audit } from "../ledger.mjs";
import { feesOf, feesWithin } from "../fees.mjs";
import { valuation } from "../valuation.mjs";
import { productCategories } from "../../workspace/seed.mjs";
import { SANCTION_LOAN_TYPE } from "../../../src/utils/productTypes.js";
import { AGREEMENT_STAGE, SANC_STAGE } from "../../../src/utils/sanctionAgreement.js";
import { DEFAULT_PENAL_INTEREST, MAX_PENAL_INTEREST } from "../../../src/utils/penalInterest.js";
import {
  COLLATERAL_TYPES,
  collateralLinesFromMaster,
  maxLoanAmount,
  OPEN_ENDED_END_DATE,
  sanctionEndDate,
  termMonths,
} from "../loan-application.mjs";
/* The sanction fields the application form adds. They are optional here so a caller
   that only sends the core loan terms still works; when sent, each is checked. */
const blank = (v) => v === undefined || v === null || v === "";
const optText = (v, label) => (blank(v) ? "" : text(v, label));
const optNumber = (v, min, max) => (blank(v) ? null : number(v, min, max));
const optDate = (v) => (blank(v) ? "" : date(v));
const optChoice = (v, choices, label) => {
  if (blank(v)) return "";
  check(choices.includes(v), `Select a valid ${label}.`);
  return v;
};
const flag = (v) => v === true || v === "true";
const timeNow = () => localStamp().time;
const dateNow = () => localStamp().date;
/*
 * The application's loan type. The Product Type is picked on each drawdown, not on the
 * sanction (human, 2026-11-12), so every sanction is written to SAP as LoanType LAS, on LAS's
 * product record LAS01, as before Product Types (src/utils/productTypes.js SANCTION_LOAN_TYPE).
 * Whatever loanType or productId a caller sends is ignored.
 */
const SANCTION_PRODUCT_ID = "LAS01";
function productFor() {
  return { product: { productId: SANCTION_PRODUCT_ID }, loanType: SANCTION_LOAN_TYPE };
}
/*
 * What the application's collateral covers, for the sanction and pledge checks. An
 * application raised with collateral lines is covered by its max loan amount (each
 * line's quantity × value × LTV ÷ 100), the figure the form showed and the requested
 * amount was capped at. One without lines (raised before them, like the seed's) is
 * covered by its pledges' eligible value, as before (valuation.mjs).
 */
const collateralCover = (s, p, pledgedOnly = true) =>
  p.collateralLines?.length && p.maxLoanAmount != null
    ? p.maxLoanAmount
    : valuation(s, p.id, pledgedOnly).eligible;
/*
 * The LAS customer for an SAP business partner chosen on the application: the one
 * already carrying that BP number, or else a new draft customer made from SAP's name
 * and category, whose KYC must be completed before the application passes stage 40.
 */
function customerForPartner(s, u, bp) {
  const linked = s.customers.filter((c) => c.sapCustomer === bp.partner);
  check(
    linked.length <= 1,
    `LAS holds ${linked.length} customers for business partner ${bp.partner} (${linked
      .map((c) => c.id)
      .join(", ")}). Resolve the duplicate before raising an application.`,
  );
  if (linked[0]) return linked[0];
  const c = {
    id: id("CUS"),
    name: bp.name || bp.partner,
    pan: "",
    // The customer master's vocabulary: an SAP organization is a Corporate customer.
    type: bp.customerType === "Individual" ? "Individual" : "Corporate",
    email: "",
    phone: "",
    address: "",
    city: "",
    state: "",
    pincode: "",
    gst: "",
    tan: "",
    lei: "",
    dematBank: "",
    dpId: "",
    dematId: "",
    status: "Draft",
    dedupe: "Pending",
    documents: [],
    createdBy: u.username,
    createdAt: today(),
    customerCode: "",
    sapCustomer: bp.partner,
    verifiedBy: "",
    opsApprovedBy: "",
  };
  s.customers.push(c);
  audit(s, u, "customerLinkedFromSap", c.id, `Business partner ${bp.partner}`);
  return c;
} 
/* The rest of the form a maker may correct before approval (human, 2026-10-29: Edit opens
   the whole sanction form): the collateral lines, when sent, from the collateral master as
   on create (prepareCommand confirmed them against SAP: pre.collateralMaster), with the
   collateral value, blended LTV and max loan worked out again; and the Fee/Charges, when
   sent. The company code and the customer are the SAP row's key and party and stay. */
function applyLineEdits(p, b, pre) {
  if (b.collateralLines !== undefined) {
    check(Array.isArray(pre?.collateralMaster), "The collateral master could not be confirmed in SAP. Try again.");
    const { lines, total, maxLoan } = collateralLinesFromMaster(b.collateralLines, pre.collateralMaster, (m) => check(false, m));
    p.collateralLines = lines;
    p.collateralValue = total;
    p.collateralType = [...new Set(lines.map((l) => l.productType))].join(", ");
    p.maxLoanAmount = maxLoan;
    p.ltvPercent = total ? Math.round((maxLoan / total) * 10000) / 100 : 0;
    check(
      blank(b.requested) ? p.requested <= maxLoan : true,
      `Requested amount cannot exceed the max loan amount of ${maxLoan.toLocaleString("en-IN")}.`,
    );
  }
  if (b.fees !== undefined) p.fees = feesOf(b.fees);
}
/* The loan terms a maker may correct before approval (proposalResubmit, proposalEdit): the
   sanction amount (still capped by the max loan), the dates and the penal interest, each only
   when sent. The customer, company code and collateral lines are SAP's keys and rows. */
function applyTermEdits(p, b, pre) {
  applyLineEdits(p, b, pre);
  if (!blank(b.requested)) {
    p.requested = number(b.requested, 1);
    p.sanction = p.requested;
    check(
      p.maxLoanAmount == null || p.requested <= p.maxLoanAmount,
      `Requested amount cannot exceed the max loan amount of ${p.maxLoanAmount?.toLocaleString("en-IN")}.`,
    );
  }
  /* The form has no end date: the 36th month's end from the start date (human, 2026-11-18), worked
     out again when the start date changes, and for one still open-ended (31-12-2999, before). */
  const startDate = blank(b.startDate) ? p.startDate : date(b.startDate),
    endDate = !blank(b.endDate)
      ? date(b.endDate)
      : startDate && (startDate !== p.startDate || !p.endDate || p.endDate === OPEN_ENDED_END_DATE)
        ? sanctionEndDate(startDate)
        : p.endDate;
  check(!startDate || !endDate || endDate >= startDate, "End date cannot be before the start date.");
  // A fee already entered keeps its date within the sanction's start and end (the dates may have just changed).
  if (p.fees?.length) feesWithin(p.fees, startDate, endDate);
  if (startDate !== p.startDate || endDate !== p.endDate) {
    p.startDate = startDate;
    p.endDate = endDate;
    if (startDate && endDate) p.tenure = termMonths(startDate, endDate);
  }
  if (!blank(b.penalCharges)) p.penalCharges = number(b.penalCharges, 0, MAX_PENAL_INTEREST);
}

/* An approved sanction's collateral, totals worked out again from its lines (as applyLineEdits). */
function setCollateralTotals(p, lines) {
  p.collateralLines = lines;
  p.collateralValue = Math.round(lines.reduce((t, l) => t + (Number(l.value) || 0), 0) * 100) / 100;
  p.maxLoanAmount = Math.round(lines.reduce((t, l) => t + (Number(l.maxLoanAmount) || 0), 0) * 100) / 100;
  p.ltvPercent = p.collateralValue ? Math.round((p.maxLoanAmount / p.collateralValue) * 10000) / 100 : 0;
  p.collateralType = [...new Set(lines.map((l) => l.productType).filter(Boolean))].join(", ");
}
const approvedSanction = (p) => [70, 80].includes(p.stage) && !!p.sanctionNo && !p.returned;

export const applicationCommands = {
  /*
   * Collateral added to an approved sanction (human, 2026-11-04), the maker's: lines from the
   * collateral master as on create (pre.collateralMaster), a held security again too, and one
   * addition at a time. They wait for the checker (pendingCollateralLines) and count nowhere.
   */
  collateralAddition(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(approvedSanction(p), "Collateral can be added only to an approved sanction.");
    check(!(p.pendingCollateralLines || []).length, "Collateral added earlier is still waiting for the checker. Wait for that decision first.");
    check(Array.isArray(pre?.collateralMaster), "The collateral master could not be confirmed in SAP. Try again.");
    const { lines } = collateralLinesFromMaster(b.collateralLines, pre.collateralMaster, (m) => check(false, m));
    // A security already pledged on the sanction may be pledged again (human, 2026-11-12): its
    // own T003 line (LineNo), TPI pledge and purchase deal.
    p.pendingCollateralLines = lines;
    p.additionBy = u.username;
    audit(s, u, "collateralAddition", p.id, lines.map((l) => `${l.securityClass} × ${l.quantity}`).join(", "));
  },
  /* The checker's decision on it: Approve makes the lines the sanction's (with their purchase
     deals, pre.securityDeals), Reject drops them; a rejection gives its reason. */
  collateralAdditionDecide(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(approvedSanction(p), "Only an approved sanction's added collateral can be decided.");
    const pending = p.pendingCollateralLines || [];
    check(pending.length, "No added collateral is waiting for approval on this sanction.");
    check(["Approve", "Reject"].includes(b.decision), "Choose Approve or Reject.");
    check(!p.additionBy || p.additionBy !== u.username, "Maker and checker must be different users.");
    if (b.decision === "Reject") {
      const reason = text(b.remarks, "Remarks");
      check(reason.length >= 10, "Give the reason for rejecting, at least 10 characters.");
      p.pendingCollateralLines = [];
      audit(s, u, "collateralAdditionRejected", p.id, reason);
      return;
    }
    const deals = new Map((pre?.securityDeals || []).map((d) => [String(d.securityClass), d.number]));
    const added = pending.map((l) => ({ ...l, transaction: deals.get(String(l.securityClass)) || l.transaction || "" }));
    setCollateralTotals(p, [...(p.collateralLines || []), ...added]);
    p.pendingCollateralLines = [];
    audit(s, u, "collateralAdditionApproved", p.id, added.map((l) => `${l.securityClass}${l.transaction ? ` deal ${l.transaction}` : ""}`).join(", "));
  },
  proposalCreate(s, u, b, { pre } = {}) {
    let entity;
    /* With `partner`, the customer is an SAP business partner that prepareCommand has
       confirmed against SAP (pre.businessPartner); otherwise a LAS customer id. */
    const bp = pre?.businessPartner;
    check(
      blank(b.partner) || bp?.partner === String(b.partner).trim(),
      "The customer could not be confirmed in SAP. Try again.",
    );
    const { product, loanType } = productFor();
    const c = bp
        ? customerForPartner(s, u, bp)
        : find(s.customers, b.customerId),
      // LAS's product record (its rate and SAP drawdown product).
      prod = find(s.products, product.productId),
      startDate = optDate(b.startDate),
      /* The sanction form sends no end date: it is the 36th month's end from the start date
         (human, 2026-11-18; 31-12-2999 before). A caller that sends the tenure instead keeps it,
         with no end date. */
      endDate = optDate(b.endDate) || (blank(b.tenure) && startDate ? sanctionEndDate(startDate) : "");
    check(
      !startDate || !endDate || endDate >= startDate,
      "End date cannot be before the start date.",
    );
    /* The loan application form sends neither rate nor tenure: the rate is the loan
       type's own (loan master) and the tenure is the start-to-end term in months. */
    check(
      !blank(b.tenure) || startDate,
      "Enter the start date.",
    );
    const p = {
      id: id("LAS"),
      customerId: c.id,
      productId: prod.id,
      requested: number(b.requested, 1),
      sanction: number(b.requested, 1),
      rate: number(blank(b.rate) ? prod.rate : b.rate, 0.01, 50),
      tenure: number(
        blank(b.tenure) ? termMonths(startDate, endDate) : b.tenure,
        1,
        120,
      ),
      frequency: b.frequency === "Quarterly" ? "Quarterly" : "Monthly",
      repayment: b.repayment === "Installment" ? "Installment" : "Bullet",
      stage: 10,
      createdAt: dateNow(),
      createdBy: u.username,
      notes: b.notes || "",
      feePaid: false,
      agreement: false,
      // Not on the form: the application is dated the day it is raised.
      proposalDate: blank(b.proposalDate) ? today() : date(b.proposalDate),
      collateralType: optChoice(
        b.collateralType,
        COLLATERAL_TYPES,
        "collateral type",
      ),
      collateralCategory: optChoice(
        b.collateralCategory,
        productCategories,
        "collateral category",
      ),
      collateralValue: optNumber(b.collateralValue, 0.01),
      ltvPercent: optNumber(b.ltvPercent, 0, 100),
      // LAS creates applications only in company code 9990 (docs/testing/LAS-E2E-TEST-SUITE.md). A blank one is filled in here, so no
      // application reaches SAP without a company code.
      companyCode: (optText(b.companyCode, "Company code") || "9990").toUpperCase(),
      /* Never entered, and empty until the checker approves the sanction (stage 30):
         then it is the facility number SAP generated (FinancialTransaction). See
         proposalAdvance. */
      sanctionNo: "",
      lan: optText(b.lan, "LAN"),
      // SAP's own values for a business partner chosen on the form, never the client's.
      partner: bp?.partner || c.sapCustomer || "",
      partnerDesc: bp?.name || c.name,
      customerType: bp?.customerType || c.type,
      // The SAP LoanType written to the sanction row: LAS (productFor).
      loanType,
      productType: prod.sap,
      productCategory: optChoice(
        b.productCategory,
        productCategories,
        "product category",
      ),
      sanctionName: optText(b.sanctionName, "Sanction name"),
      startDate,
      endDate,
      limitCurrency: optChoice(b.limitCurrency, ["INR"], "limit currency"),
      currency: optChoice(b.currency, ["INR"], "currency"),
      // 18% unless the maker sends another (2026-11-17; utils/penalInterest.js).
      penalCharges: blank(b.penalCharges) ? DEFAULT_PENAL_INTEREST : number(b.penalCharges, 0, MAX_PENAL_INTEREST),
      // Fee/Charges: posted on the facility when the checker's Approve generates it; each within the sanction's dates.
      fees: feesWithin(feesOf(b.fees), startDate, endDate),
      additionalInterest: optNumber(b.additionalInterest, 0, 50),
      incremental: flag(b.incremental),
      gst: flag(b.gst),
      isin: optText(b.isin, "ISIN"),
      issueStart: optDate(b.issueStart),
      issueEnd: optDate(b.issueEnd),
      faceValue: optNumber(b.faceValue, 0),
      interestCalc: optChoice(
        b.interestCalc,
        [`Actual / ${s.settings.dayBasis}`],
        "interest calculation",
      ),
      redemptionPremium: optNumber(b.redemptionPremium, 0, 100),
      securityNo: optText(b.securityNo, "Security number"),
      createdTime: timeNow(),
      approvedOn: null,
      approvedTime: null,
      /* SAP's serial number of the application's row in ZFS_LAS_WEB_T001 (LasSanction),
         which prepareCommand created. */
      sapSrNo: pre?.lasSanction?.srNo || "",
    };
    check(
      Number.isInteger(p.tenure),
      "Tenure must be a whole number of months.",
    );
    /* Collateral lines, when sent, name collateral master securities that
       prepareCommand has confirmed against SAP (pre.collateralMaster); each line's
       LTV is its security's, from the collateral master. Their values total the
       collateral value, which a total sent by the client must agree with; the max
       loan is the total of each line's value × LTV, and the application's LTV is the
       blended figure it works out to (max loan ÷ collateral value). */
    let lineMax = null;
    if (b.collateralLines !== undefined) {
      check(
        Array.isArray(pre?.collateralMaster),
        "The collateral master could not be confirmed in SAP. Try again.",
      );
      const { lines, total, maxLoan } = collateralLinesFromMaster(
        b.collateralLines,
        pre.collateralMaster,
        (m) => check(false, m),
      );
      check(
        blank(b.collateralValue) || Number(b.collateralValue) === total,
        "Collateral value must equal the total of the collateral lines.",
      );
      p.collateralLines = lines;
      p.collateralValue = total;
      p.collateralType = [...new Set(lines.map((l) => l.productType))].join(
        ", ",
      );
      lineMax = maxLoan;
      p.ltvPercent = total ? Math.round((maxLoan / total) * 10000) / 100 : 0;
    }
    // SAP company code (BUKRS): up to four letters or digits.
    check(
      !p.companyCode || /^[A-Z0-9]{1,4}$/.test(p.companyCode),
      "Company code must be up to 4 letters or digits.",
    );
    /* Always recalculated here; a figure sent by the client must agree with it. */
    p.maxLoanAmount =
      lineMax ?? maxLoanAmount(p.collateralValue, p.ltvPercent);
    check(
      blank(b.maxLoanAmount) || Number(b.maxLoanAmount) === p.maxLoanAmount,
      lineMax != null
        ? "Max loan amount must equal the total of each line's quantity × value × LTV % ÷ 100."
        : "Max loan amount must equal collateral value × LTV % ÷ 100.",
    );
    // The requested amount is never more than the collateral allows.
    check(
      p.maxLoanAmount == null || p.requested <= p.maxLoanAmount,
      `Requested amount cannot exceed the max loan amount of ${p.maxLoanAmount?.toLocaleString("en-IN")}.`,
    );
    check(
      !p.issueStart || !p.issueEnd || p.issueEnd >= p.issueStart,
      "Issue end cannot be before the issue start.",
    );
    s.proposals.unshift(p);
    if (pre?.lasSanction)
      audit(
        s,
        u,
        "SAP_LAS_SANCTION_CREATED",
        p.id,
        `Serial number ${pre.lasSanction.srNo} in company code ${pre.lasSanction.companyCode} (ZFS_LAS_WEB_T001), ${pre.lasSanction.lines ?? 0} collateral line(s) (ZFS_LAS_WEB_T003)`,
      );
    entity = p.id;
    return entity;
  },
  /* A maker removes an application raised in error, before it reaches sanction
     approval. Its SAP row was deleted by prepareCommand first. Collateral
     already recorded against it would be left without an application, so it blocks. */
  proposalDelete(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(
      [10, 20].includes(p.stage),
      "Only an application that has not reached sanction approval can be deleted.",
    );
    check(
      !s.collateral.some((c) => c.proposalId === p.id),
      "Collateral is recorded against this application, so it cannot be deleted.",
    );
    s.proposals = s.proposals.filter((x) => x.id !== p.id);
    if (pre?.lasSanction)
      audit(
        s,
        u,
        "SAP_LAS_SANCTION_DELETED",
        p.id,
        `Serial number ${pre.lasSanction.srNo} in company code ${pre.lasSanction.companyCode}${pre.lasSanction.alreadyGone ? " was already gone in SAP" : " deleted in SAP"}`,
      );
    return p.id;
  },
  proposalAdvance(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id),
      c = find(s.customers, p.customerId);
    /* The agreement flow (human, 2026-11-17; src/utils/sanctionAgreement.js). The checker's Approve
       (pre.agreementOffer, sap/sanction-agreement.mjs offerAgreement) creates no facility: it moves the
       application to the agreement stage, Status still 01, every sanction check made as before. */
    if (pre?.agreementOffer) {
      check(b.approve === true && p.stage === 30, "Only an application at sanction approval can be approved by the checker.");
      check(!p.returned, "This application was returned to the maker. The maker must resubmit it first.");
      check(["checker", "admin"].includes(u.role), "Sanction requires a checker.");
      own(u, p);
      check(p.sanction <= collateralCover(s, p, false), "Sanction exceeds eligible collateral value.");
      p.stage = AGREEMENT_STAGE;
      p.sancStage = SANC_STAGE.offered;
      p.checkerApprovedBy = u.username;
      p.checkerApprovedOn = dateNow();
      audit(s, u, "SANCTION_AGREEMENT_OFFERED", p.id, `Approved by the checker; agreement ${pre.agreementOffer.agreementId} offered to the customer`);
      return;
    }
    /* Then, once the customer signed and TPI pledged (SancStage 30), the facility: LAS's job
       (sanction-pipeline.mjs) approves it in the name of the checker who approved it. */
    if (p.stage === AGREEMENT_STAGE) {
      check(b.approve === true && p.sancStage === SANC_STAGE.pledged, "The facility is created only once the customer has signed the agreement and TPI has pledged the collateral.");
      check(["checker", "admin"].includes(u.role), "Sanction requires a checker.");
      own(u, p);
      check(pre?.facility?.number, "SAP did not return a facility number, so the sanction was not approved.");
      p.approvedBy = u.username;
      p.approvedOn = dateNow();
      p.approvedTime = timeNow();
      p.sanctionNo = pre.facility.number;
      p.securityDeals = pre?.securityDeals || [];
      p.sancStage = SANC_STAGE.facility;
      delete p.sapApproval;
      audit(s, u, "SAP_FACILITY_CREATED", p.id, `Sanction No ${pre.facility.number} (SAP facility) in company code ${pre.facility.companyCode}, after the signed agreement and the pledge`);
      p.stage = 31;
      return;
    }
    /* The maker's flow (human, 2026-11-22): an application from the portal or the maker's own list is
       at Application created (10) or Credit assessment (20). The maker sends it to the checker, which
       moves it to Sanction approval (30) with its fees. Only the checker's Approve at 30 sanctions it,
       and it goes straight to fee collection, with every sanction check. */
    check(
      b.approve !== true || p.stage === 30,
      "Only an application at sanction approval can be approved by the checker. Send it to the checker first.",
    );
    const approving = b.approve === true && p.stage === 30;
    const next = approving
      ? 31
      : [10, 20].includes(p.stage)
        ? 30
        : { 30: 31, 31: 40, 40: 50, 50: 60, 60: 70 }[p.stage];
    check(next, "Proposal cannot advance.");
    check(
      !p.returned,
      "This application was returned to the maker. The maker must resubmit it first.",
    );
    if (p.stage === 30 || approving) {
      check(
        ["checker", "admin"].includes(u.role),
        "Sanction requires a checker.",
      );
      own(u, p);
      check(
        p.sanction <= collateralCover(s, p, false),
        "Sanction exceeds eligible collateral value.",
      );
      p.approvedBy = u.username;
      p.approvedOn = dateNow();
      p.approvedTime = timeNow();
      /* The Sanction No is SAP's: the facility prepareCommand created for this approval.
         Never taken from the request, and never made up: no facility, no approval. */
      check(pre?.facility?.number, "SAP did not return a facility number, so the sanction was not approved.");
      p.sanctionNo = pre.facility.number;
      // The SecurityDeal SAP created for each collateral line, before the facility.
      p.securityDeals = pre?.securityDeals || [];
      delete p.sapApproval;
      if (p.securityDeals.length)
        audit(
          s,
          u,
          "SAP_SECURITY_DEAL_CREATED",
          p.id,
          p.securityDeals.map((d) => `${d.number} (security class ${d.securityClass})`).join(", "),
        );
      if (pre?.facility)
        audit(
          s,
          u,
          "SAP_FACILITY_CREATED",
          p.id,
          [
            `Sanction No ${pre.facility.number} (SAP facility) in company code ${pre.facility.companyCode}`,
            ...(pre.facility.messages || []),
          ].join(" · "),
        );
    } else
      check(
        ["maker", "admin"].includes(u.role),
        "This stage requires a maker.",
      );
    if ([10, 20].includes(p.stage) && !approving) {
      check(
        collateralCover(s, p, false) >= p.requested,
        "Add sufficient eligible collateral before sending it to the checker.",
      );
      p.createdBy = u.username;
    }
    if (p.stage === 31) {
      check(b.reference, "Record the fee collection reference.");
      p.feePaid = true;
      p.feeReference = b.reference;
    }
    if (p.stage === 40)
      check(kycDone(c.status), "Customer KYC approval is pending.");
    if (p.stage === 50) {
      check(b.reference, "Record the signed agreement reference.");
      p.agreement = true;
      p.agreementReference = b.reference;
    }
    if (p.stage === 60) {
      check(
        collateralCover(s, p) >= p.sanction,
        "Confirmed pledges do not cover the sanctioned limit.",
      );
    }
    p.stage = next;
  },
  /* Reject (human, 2026-11-22): the maker rejects an application before it goes to the checker
     (stage 10 or 20); the checker rejects one at sanction approval (30). The SAP row's Status
     follows each one (loan-sanction.mjs). */
  proposalReject(s, u, b) {
    const p = find(s.proposals, b.id);
    if (p.stage === 30) {
      check(["checker", "admin"].includes(u.role), "Only the checker can reject an application at sanction approval.");
      own(u, p);
    } else {
      check([10, 20].includes(p.stage) && ["maker", "admin"].includes(u.role), "The maker rejects an application before it goes to the checker.");
    }
    check(!p.returned, "Only applications pending approval can be rejected.");
    check(
      !s.collateral.some(
        (c) => c.proposalId === p.id && c.status === "Pledged",
      ),
      "Release confirmed pledges before rejecting a proposal.",
    );
    p.rejectionReason = text(b.reference, "Rejection reason");
    p.rejectedBy = u.username;
    p.rejectedOn = dateNow();
    p.stage = 99;
  },
  /* Return to maker (reverse, pushback): the checker asks for changes on an application at sanction
     approval (30); it goes back to the maker at stage 10 with the reason, out of the checker's queue
     until the maker resubmits it. */
  proposalReverse(s, u, b) {
    const p = find(s.proposals, b.id);
    check(["checker", "admin"].includes(u.role), "Only the checker can return an application to the maker.");
    own(u, p);
    check(
      p.stage === 30 && !p.returned,
      "Only an application at sanction approval can be returned to the maker.",
    );
    p.returnReason = text(b.reference, "Reason for returning");
    p.returnedBy = u.username;
    p.returnedOn = dateNow();
    p.returned = true;
    p.stage = 10;
  },
  /* The checker withdraws an agreement the customer has not signed (human, 2026-11-18): the
     application goes back to the maker, as a pushback does, with the reason. sap/sanction-agreement.mjs
     withdrawAgreement marks the offer withdrawn and sets T001 Status 04 first. */
  agreementWithdraw(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    // Once the checker has approved, the application is not returned or rejected (human, 2026-11-22).
    check(false, "The checker's approval cannot be withdrawn: an approved application is not returned to the maker or rejected.");
    check(pre?.agreementWithdrawn, "SAP did not record the withdrawal, so nothing was changed.");
    p.returnReason = `Agreement withdrawn: ${text(b.reference, "Reason for withdrawing")}`;
    p.returnedBy = u.username;
    p.returnedOn = dateNow();
    p.returned = true;
    p.stage = 10;
    p.sancStage = "";
  },
  /* The maker records the copy the customer signed on paper (human, 2026-11-18: customers without a
     portal account), as the portal's signature does: sap/sanction-agreement.mjs recordSignature
     stores it and sets T001 SancStage 20; pledging is initiated next (command.controller.mjs). */
  agreementSignedUpload(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(p.stage === AGREEMENT_STAGE, "This application has no agreement waiting for a signature.");
    check(pre?.agreementSigned, "SAP did not store the signed agreement, so nothing was changed.");
    p.sancStage = SANC_STAGE.signed;
    p.agreementSignedOn = pre.agreementSigned.signedOn;
  },
  /* The maker sends a returned application back to the checker, pending again, with the
     corrections the checker asked for (human, 2026-10-27): the sanction amount, the dates and
     the penal interest, each only when sent. The customer, company code and collateral lines
     are SAP's keys and rows, so they stay as saved. The post-commit sync writes the
     corrected values to the application's ZFS_LAS_WEB_T001 row with Status 01. */
  proposalResubmit(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(p.returned, "Only an application returned by the checker can be resubmitted.");
    applyTermEdits(p, b, pre);
    p.returned = false;
    p.resubmittedBy = u.username;
    p.resubmittedOn = today();
  },
  /* The maker corrects an application still waiting for the checker (human, 2026-10-28; the
     whole form since 2026-10-29): the same fields as a resubmission, on the same SAP row (no
     new application); prepareCommand writes the changed collateral lines and fee first. Only before the
     checker decides: an approved, rejected or returned one is not edited here, and a returned
     one goes through Edit & Resubmit. The post-commit sync writes the row, still Status 01. */
  proposalEdit(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    check(
      [10, 20, 30].includes(p.stage) && !p.returned && !p.approvedBy && !p.sanctionNo,
      "Only an application waiting for the checker's approval can be edited.",
    );
    applyTermEdits(p, b, pre);
    p.editedBy = u.username;
    p.editedOn = today();
  },
  limitRequest(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(
      [70, 80].includes(p.stage),
      "Only approved facilities can request a limit revision.",
    );
    const amount = number(b.amount, 1);
    check(
      amount <= valuation(s, p.id).eligible,
      "Requested limit exceeds eligible pledged collateral.",
    );
    check(
      amount >= valuation(s, p.id).outstanding,
      "Requested limit is below current exposure.",
    );
    const r = {
      id: id("REQ"),
      type: "Limit revision",
      proposalId: p.id,
      amount,
      status: "Pending",
      createdAt: today(),
      createdBy: u.username,
      reference: optionalText(b.reference, "Revision reason"),
    };
    s.requests.unshift(r);
    entity = r.id;
    return entity;
  },
};
