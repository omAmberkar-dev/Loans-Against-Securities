/*
 * The form definitions behind each workflow button. Each opens the shared form modal;
 * submitting it runs the named command through the API.
 */
import { getBusinessPartners, getCompanyCodes } from "../api/endpoints.js";
import { indian, lineValue, maxLoanAmount, parseAmount } from "../utils/amount.js";
import { date, day, localDay, tenureEndDate } from "../utils/format.js";
import {
  CollateralLines,
  collateralMaster,
  lineFrom,
  newLine,
  units,
  valuationProblem,
} from "./CollateralLines.jsx";
import { missingLtv, securityName } from "./collateralMaster.js";
import { DrawdownCollateral, drawdownLine } from "./DrawdownCollateral.jsx";
import { FeeCharges, feeProblem, initialFees, newFee, serializeFees } from "./FeeCharges.jsx";
import { PledgedLines, SanctionFees } from "./PledgedLines.jsx";
import { CALC_METHODS, FREQUENCIES, INTEREST_CATEGORIES, MONTH_END, REPAYMENT_FREQUENCIES, REPAYMENT_TYPE_OPTIONS } from "../pages/loans/drawdownCodes.js";
import { nf, remarks } from "./fields.js";
import { DEFAULT_COMPANY_CODE } from "../utils/companyCode.js";
import { DEFAULT_PENAL_INTEREST, MAX_PENAL_INTEREST, penalText } from "../utils/penalInterest.js";
import { alphaOut } from "../utils/sapNumber.js";
import { applicationId } from "../utils/display.js";
import { DRAWDOWN_PRODUCT_OPTIONS, DRAWDOWN_PRODUCT_TYPE_CODE, productByKey, repaymentAllowed, sanctionDrawdownProduct } from "../utils/productTypes.js";
/* A numeric SAP number as SAP's own screens show it, without the leading zeros its
   ALPHA conversion stores ("0300000123" → "300000123"). Display only: the stored
   value is what is submitted. */
export const unpadded = alphaOut;
export function workflowForms(workspace) {
  const { customer, data, drawableSanctions, facilityOptions, form, go, options, product, security, setModal, setTab } =
    workspace;
  const newCustomer = () =>
    form("New customer", "customerCreate", [
      nf("name", "Customer name"),
      nf("type", "Customer type", {
        options: ["Individual", "Corporate"],
        default: "Individual",
      }),
      nf("pan", "PAN"),
      nf("email", "Email address", { type: "email" }),
      nf("phone", "Mobile number"),
      nf("address", "Address"),
      nf("gst", "GSTIN", { required: false }),
      nf("tan", "TAN", { required: false }),
      nf("lei", "LEI", { required: false }),
      nf("dematBank", "Demat bank"),
      nf("dpId", "DP ID"),
      nf("dematId", "Demat account / client ID"),
    ]);
  /* The loan application: three sections in this order (customer, collateral, loan
     terms), three fields to a row, and only these fields. Company code and customer are SAP's lists (companyCodeSet and
     businessPartnerSet), read each time the form opens; the customer's type follows
     from the business partner chosen, and the max loan amount is always the total of each collateral
     line's quantity × value × its own LTV ÷ 100 — none of them can be typed. The sanction
     number is assigned on save and shown on the application afterwards. */
  /* Collateral lines, as submitted (serializeLines): their total quantity, to the
     three decimals a line holds, null until every line has one. */
  const quantityTotal = (lines) =>
    lines.length && lines.every((l) => l.quantity != null)
      ? Math.round(lines.reduce((t, l) => t + l.quantity, 0) * 1000) / 1000
      : null;
  /* Max loan: each line's total value (quantity × collateral value) at its security's
     LTV, totalled; null until every line has a quantity, a value and an LTV. */
  const lineMax = (l) =>
    maxLoanAmount(lineValue(l.quantity, l.collateralValue), l.ltvPercent);
  const maxTotal = (lines) =>
    lines.length && lines.every((l) => lineMax(l) != null)
      ? Math.round(lines.reduce((t, l) => t + lineMax(l), 0) * 100) / 100
      : null;
  // Total value (quantity × collateral value), totalled; null until every line has both.
  const valueTotal = (lines) =>
    lines.length && lines.every((l) => lineValue(l.quantity, l.collateralValue) != null)
      ? Math.round(lines.reduce((t, l) => t + lineValue(l.quantity, l.collateralValue), 0) * 100) / 100
      : null;
  /* The collateral grid's pieces, shared by the loan application form and Add collateral (human,
     2026-11-04: the same selection on both): the collateral master the lines choose from, what a
     line submits, and what is wrong with the lines. */
  const collateralKit = () => {
  /* The collateral master records the lines choose from, filled when they load. A
     line submits the security's SAP key (entity set and SecurityClass) and the LTV
     its record carries, never a typed one. */
  const master = collateralMaster();
  /* Why a line's FSDB valuation is missing (human, 2026-11-03): carried by each submitted
     line under a symbol, which the request body (JSON) leaves out, for the check below. */
  const UNVALUED = Symbol("valuation problem");
  const serializeLines = (lines) =>
    lines.map((l) => {
      const r = master.records.get(l.securityId);
      return {
        productType: l.productType,
        entitySet: r?.entitySet || "",
        securityClass: r?.securityClass || "",
        quantity: units(l.quantity),
        collateralValue: parseAmount(l.collateralValue).value ?? null,
        ltvPercent: r?.ltvPercent ?? null,
        [UNVALUED]: valuationProblem(l),
      };
    });
  const collateralProblem = (lines) => {
    if (master.problem) return master.problem;
    if (!lines.length) return "Add at least one collateral.";
    for (const [i, l] of lines.entries()) {
      const n = `Line ${i + 1}: `,
        r = master.records.get(`${l.entitySet}/${l.securityClass}`);
      if (!l.productType) return n + "select a collateral type.";
      if (!r) return n + "select a security.";
      if (l.quantity == null)
        return n + "enter a quantity above zero (up to 3 decimals).";
      // The collateral value is FSDB's price, never typed: none, and the line waits.
      if (l[UNVALUED]) return n + l[UNVALUED];
      if (!(l.collateralValue > 0))
        return n + "the collateral value has no FSDB market price yet.";
      if (l.ltvPercent == null) return n + missingLtv(r);
      if (
        lines.findIndex(
          (x) =>
            x.entitySet === l.entitySet && x.securityClass === l.securityClass,
        ) !== i
      )
        return n + `${securityName(r) || r.securityClass} is already listed.`;
    }
  };
    return { master, serializeLines, collateralProblem };
  };
  /* The loan application form: new (no `existing`), or the whole saved application opened
     for the maker to edit before approval, or to correct after a pushback (`resubmit`)
     (human, 2026-10-29). Editing keeps the record: the company code and the customer are
     the SAP row's key and party, shown and not changed; everything else is filled in as
     saved and may be changed; the save goes to the same application (proposalEdit /
     proposalResubmit), never a new one. */
  /* `extraLine`: the saved lines and one empty line after them, for collateral to add (the Limit
     Monitoring Report's Pledge Extra Collateral, human 2026-11-04). */
  /* `shortfall` (₹, with extraLine): the facility's shortfall, the max loan its line must bring:
     the quantity is worked out from the security's LTV and live price (human, 2026-11-12;
     CollateralLines.jsx coverQuantity). */
  /* `portal` (a new application only): one created from a loan application customers submitted on
     the Customer Onboarding portal (pages/applications/PortalLoanApplicationDialog.jsx):
     { initial: { partner, requested, startDate }, extra: { portalLoanApplicationId }, onCancel,
     onSaved(result) }. The Customer list then offers only that business partner (picked, so it
     cannot be changed); onCancel runs when the form is closed without saving. */
  /* A sanction's Fee/Charge dates fall within its start and end: the end date as saved, else the one a new sanction gets from its start. */
const sanctionFeeRange = (v, existing) => ({
  from: v.startDate || "",
  to: (existing && v.startDate === existing.startDate && existing.endDate) || (v.startDate ? tenureEndDate(v.startDate) : ""),
});
const proposalForm = (existing = null, resubmit = false, { extraLine = false, shortfall = 0, portal = null } = {}) => {
    /* The business partners as SAP returned them, by BP number, so the customer type
       can be read from the one chosen. Filled when the Customer list loads. */
    const partners = new Map();
    const portalPartner = !existing && portal?.initial?.partner ? String(portal.initial.partner) : "";
    const { master, serializeLines, collateralProblem } = collateralKit();
    const editing = !!existing;
    /* The saved application as the form holds values: lines, figures and fees as typed. An
       amount never saved opens empty, not 0 (human, 2026-11-03): SAP reads a blank amount as 0,
       and the Sanction Amount (at least ₹1) and a fee (above 0) cannot have been saved as 0, so
       there 0 is none. The penal interest too (human, 2026-11-03: "wherever the value is 0 keep
       it blank"): SAP holds an unset PenalInterest as 0; a real 0% is typed again. Since
       2026-11-17 an unset one opens at the default 18% (utils/penalInterest.js), as a new one does. */
    const saved = editing && {
      collateralLines: (existing.collateralLines || []).length
        ? [...existing.collateralLines.map(lineFrom), ...(extraLine ? [newLine(shortfall > 0 ? { shortfall } : {})] : [])]
        : [newLine()],
      requested: existing.requested > 0 ? indian(existing.requested) : "",
      startDate: existing.startDate || localDay(),
      penalCharges: penalText(existing.penalCharges || DEFAULT_PENAL_INTEREST),
      fees: (existing.fees || []).length
        ? existing.fees.map((f) => ({ ...newFee(), flowType: f.flowType, amount: f.amount > 0 ? indian(f.amount) : "", date: f.date }))
        : initialFees(),
    };
    /* Edit shows the application's company code and customer as saved, read-only. */
    const keyFields = editing
      ? [
          nf("companyCode", "Company code", {
            tip: "The SAP company code the application is saved in. It cannot be changed.",
            compute: () => existing.companyCode,
            submit: false,
          }),
          nf("partner", "Customer", {
            tip: "The SAP business partner the application is for. It cannot be changed.",
            compute: () => [unpadded(existing.partner || ""), existing.partnerDesc].filter(Boolean).join(" – "),
            size: "lg",
            submit: false,
          }),
          nf("customerType", "Customer type", {
            tip: "From the business partner's category in SAP. It cannot be edited.",
            compute: () => existing.customerType,
            submit: false,
          }),
        ]
      : null;
    return form(
      editing ? (resubmit ? "Edit & resubmit application" : `Edit application ${unpadded(existing.sapSrNo) || existing.id}`) : "New loan application",
      editing ? (resubmit ? "proposalResubmit" : "proposalEdit") : "proposalCreate",
      [
        nf("hCustomer", "Customer and application details", { type: "heading" }),
        ...(keyFields || [
        // SAP's company codes; the code is submitted, its name shown beside it.
        nf("companyCode", "Company code", {
          tip: "The SAP company code the facility is booked in",
          default: DEFAULT_COMPANY_CODE,
          load: () =>
            getCompanyCodes().then((r) =>
              r.records.map((c) => ({
                value: c.code,
                label: c.name ? `${c.code} – ${c.name}` : c.code,
              })),
            ),
          empty: "SAP returned no company codes.",
        }),
        /* SAP's business partners. The BP number is the value submitted (as
           `partner`); the name shows beside it and is never sent in its place. */
        nf("partner", "Customer", {
          tip: portalPartner
            ? "The portal customer's SAP business partner. It cannot be changed."
            : "An SAP business partner. Its BP number is saved.",
          size: "lg",
          load: () =>
            getBusinessPartners().then((r) =>
              r.records.filter((p) => !portalPartner || p.partner === portalPartner).map((p) => {
                partners.set(p.partner, p);
                const shown = unpadded(p.partner);
                return {
                  value: p.partner,
                  label: p.name ? `${shown} – ${p.name}` : shown,
                };
              }),
            ),
          empty: portalPartner
            ? `SAP's customer list does not hold business partner ${unpadded(portalPartner)}.`
            : "SAP returned no customers.",
          check: (v) =>
            v.partner && !partners.get(v.partner)?.customerType
              ? "SAP does not record this partner as an individual or an organization."
              : undefined,
        }),
        nf("customerType", "Customer type", {
          tip: "From the business partner's category in SAP. It cannot be edited.",
          compute: (v) => partners.get(v.partner)?.customerType,
        }),
        ]),
        /* The start date first (human, 2026-11-14): the collateral below is valued at FSDB's prices
           of that day (CollateralLines valuationDateOf). No end date: the server sets the 36th month's
           end from the start date (human, 2026-11-18; sanctionEndDate). Each drawdown has its own. */
        nf("startDate", "Start date", {
          type: "date",
          default: localDay(),
          size: "sm",
          tip: "The sanction's start date. The collateral is valued at FSDB's prices of this day.",
        }),
        nf("hCollateral", "Collateral details", { type: "heading" }),
        nf("collateralLines", "Collateral", {
          component: CollateralLines,
          default: [newLine()],
          props: { master, valuationDateOf: (v) => v.startDate },
          wide: true,
          serialize: serializeLines,
          check: (v) => collateralProblem(v.collateralLines),
        }),
        /* Totals of the lines: the max loan (sent, and re-checked by the server), the
           quantity and the number of lines (shown only). The server still works out the
           collateral value and blended LTV from the lines; the form no longer shows them.
           On the plain field surface, as the fields beside them, and without a "₹" before
           the figure: the label names the currency (human, 2026-10-29). */
        nf("maxLoanAmount", "Max loan amount (₹)", {
          tip: "The total of each line's quantity × collateral value × LTV ÷ 100",
          compute: (v) => maxTotal(v.collateralLines),
          format: (n) => indian(n),
          // The three totals on one compact line (human, 2026-11-09: "too large").
          size: "sm",
          row: "totals",
        }),
        nf("totalQuantity", "Total quantity", {
          tip: "The total of the collateral lines' quantities",
          compute: (v) => quantityTotal(v.collateralLines),
          format: (n) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 }),
          submit: false,
          size: "xs",
          row: "totals",
        }),
        nf("collateralCount", "No. of collaterals", {
          tip: "How many collateral lines the application has",
          compute: (v) => v.collateralLines.length || null,
          format: String,
          submit: false,
          size: "xs",
          row: "totals",
        }),
        nf("hLoan", "Loan application details", { type: "heading" }),
        /* No Product Type here (human, 2026-11-12): it is picked on each drawdown. The sanction is
           saved as LoanType LAS (server: commands/applications.mjs productFor). */
        /* The amount, the dates and the penal interest on one line, the dates narrow
           (human, 2026-10-28). The amount opens as the max loan total and keeps to it
           until the maker types another (Form.jsx follow); the cap below still applies. */
        nf("requested", "Sanction Amount (₹)", {
          type: "amount",
          min: 1,
          minMessage: "Must be at least 1.",
          placeholder: "e.g. 20,00,000 or 20L",
          tip: "Filled with the max loan amount. Type a lower amount to change it; clear it to use the max loan amount again.",
          follow: (v) => v.maxLoanAmount,
          row: "terms",
          size: "sm",
          // Never more than the collateral allows (the server checks the same).
          check: (v) =>
            v.maxLoanAmount != null && v.requested > v.maxLoanAmount
              ? `Cannot exceed the max loan amount of ${indian(v.maxLoanAmount, true)}.`
              : "",
        }),
        /* 18% by default (2026-11-17, utils/penalInterest.js); this form is the maker's (proposalCreate /
           proposalEdit / proposalResubmit are maker-only), so only the maker changes it. Left blank, the
           server saves the default. The server caps it at 50%. */
        nf("penalCharges", "Penal interest (%)", {
          tip: `Extra interest charged on overdue amounts: ${penalText(DEFAULT_PENAL_INTEREST)} by default. Only the maker can change it (up to ${MAX_PENAL_INTEREST}%).`,
          type: "percent",
          row: "terms",
          size: "xs",
          default: penalText(DEFAULT_PENAL_INTEREST),
          placeholder: penalText(DEFAULT_PENAL_INTEREST),
          check: (v) =>
            v.penalCharges > MAX_PENAL_INTEREST ? `Cannot be more than ${MAX_PENAL_INTEREST}%.` : undefined,
        }),
        // Fee/Charges: flow type, amount and date per row; posted on the facility when the
        // checker's Approve generates the Sanction No (server/integrations/sap/fees.mjs).
        nf("fees", "Fees & Charges", {
          tab: "Fees & Charges",
          component: FeeCharges,
          // A percentage fee is of the Sanction Amount (human, 2026-11-04); the Date defaults to
          // the Sanction Start Date.
          props: { highlightTotals: true, principalOf: (v) => v.requested, defaultDateOf: (v) => v.startDate, rangeOf: (v) => sanctionFeeRange(v, existing) },
          // One blank entry row to start with; left blank, it is no fee.
          default: initialFees(),
          serialize: serializeFees,
          check: (v) => feeProblem(v.fees, sanctionFeeRange(v, existing)),
        }),
        // The maker's review notes for the checker (human, 2026-11-25): one line pinned above the buttons, sent with the save
        // and kept in the audit trail (the command's reference).
        nf("reference", "Review notes (optional)", { required: false, pinned: true, placeholder: "Review notes for the checker (optional)" }),
      ],
      saved || (!editing && portal?.initial) || {},
      // An edit names the application it changes. A new one is saved, then initiated for collateral pledging in TPI (human,
      // 2026-11-03: server/controllers/pledging.controller.mjs). One from the portal names its portal application too.
      // In the agreement flow (data.agreementFlow, src/utils/sanctionAgreement.js) pledging follows the customer's signature.
      editing ? { id: existing.id } : { ...(!data.agreementFlow && { initiatePledging: true }), ...(portal?.extra || {}) },
      (r) => {
        // A resubmitted application is pending again: shown on the Pending tab, not left under Reversed.
        if (resubmit) setTab?.("pending");
        /* Saved in SAP but not initiated: the application opens with TPI's reason and its
           Initiate Pledging button, never as a success (the notice says so too). */
        setModal({
          type: "proposal",
          id: editing ? existing.id : r.id,
          ...(r?.pledging && !r.pledging.initiated && { pledgingError: r.pledging.error }),
        });
        if (!editing) portal?.onSaved?.(r);
      },
      3,
      editing ? (resubmit ? "Resubmit for approval" : "Save changes") : data.agreementFlow ? "Save and send to checker" : "Save and Initiate Pledging",
      editing || data.agreementFlow
        ? undefined
        : {
            title: "Save and initiate pledging",
            message:
              "Your Sanction Application will be saved and initiated for Collateral Pledging. The application will be forwarded to the Sanction Checker only after collateral approval.",
            ok: "Confirm and Initiate Pledging",
          },
      undefined,
      // Closed without saving (Cancel, Esc): the portal application is released (portal only).
      editing ? undefined : portal?.onCancel,
      // A sanction is not created while the customer's Demat details are missing (forms/detailsGate.js).
      editing ? undefined : { kind: "demat", partnerOf: (v) => v.partner },
    );
  };
  const newProposal = () => proposalForm();
  /* A new application from a portal loan application, pre-filled ({ initial, extra, onCancel, onSaved }). */
  const portalProposal = (portal) => proposalForm(null, false, { portal });
  const editProposal = (p, resubmit = false, options) => proposalForm(p, resubmit, options);
  /* Add collateral to an approved sanction (human, 2026-11-04): the same collateral grid as the
     loan application (collateral type, then the security from SAP's collateral master, FSDB's
     value, its LTV), for securities not on the sanction yet. Saving writes the lines to SAP
     (T003) and sends them to TPI for pledging; the checker approves them once TPI has pledged
     them, which makes their purchase deals (collateral-addition.controller.mjs). */
  /* `shortfall` (₹): opened for a facility's shortfall (Limit Monitoring): the line brings that much max loan, its quantity from the LTV and live price. */
  const addCollateral = (pid = "", { shortfall = 0 } = {}) => {
    const p = data.proposals.find((x) => x.id === pid);
    if (!p) return;
    const { master, serializeLines, collateralProblem } = collateralKit();
    return form(
      `Add collateral · Sanction No. ${alphaOut(p.sanctionNo) || p.sanctionNo}`,
      "collateralAddition",
      [
        /* The sanction as saved, read only (human, 2026-11-04: "entire sanction detail with only
           collateral updation enabled"): the same sections as the sanction form. */
        nf("hCustomer", "Customer and application details", { type: "heading" }),
        nf("companyCode", "Company code", {
          compute: () => p.companyCode,
          submit: false,
        }),
        nf("partner", "Customer", {
          compute: () => [unpadded(p.partner || ""), p.partnerDesc].filter(Boolean).join(" – "),
          submit: false,
          size: "lg",
        }),
        nf("customerType", "Customer type", {
          compute: () => p.customerType,
          submit: false,
        }),
        nf("sanctionNo", "Sanction No.", {
          compute: () => alphaOut(p.sanctionNo) || p.sanctionNo,
          submit: false,
        }),
        nf("requestId", "Request Id", {
          compute: () => unpadded(p.sapSrNo || ""),
          submit: false,
        }),
        nf("hPledged", "Collateral pledged on the sanction", { type: "heading" }),
        nf("pledgedLines", "Collateral pledged", {
          component: PledgedLines,
          props: { lines: p.collateralLines || [], companyCode: p.companyCode },
          wide: true,
          default: [],
          submit: false,
        }),
        nf("pledgedValue", "Total collateral value (₹)", {
          compute: () => p.collateralValue != null ? indian(p.collateralValue) : "",
          submit: false,
        }),
        nf("pledgedMaxLoan", "Max loan amount (₹)", {
          compute: () => p.maxLoanAmount != null ? indian(p.maxLoanAmount) : "",
          submit: false,
        }),
        nf("hLoan", "Loan application details", { type: "heading" }),
        nf("requested", "Sanction Amount (₹)", {
          compute: () => p.requested > 0 ? indian(p.requested) : "",
          submit: false,
          row: "terms",
        }),
        nf("startDate", "Start date", {
          compute: () => (p.startDate ? date(p.startDate) : ""),
          submit: false,
          row: "terms",
        }),
        nf("penalCharges", "Penal interest (%)", {
          compute: () => p.penalCharges ? p.penalCharges + "%" : "",
          submit: false,
          row: "terms",
        }),
        nf("fees", "Fees & Charges", {
          tab: "Fees & Charges",
          component: SanctionFees,
          props: { fees: p.fees || [], startDate: p.startDate },
          default: [],
          submit: false,
        }),
        // The one part that can change: the collateral to add.
        nf("hCollateral", "Collateral to add", { type: "heading" }),
        /* The shortfall beside what is pledged for it (human, 2026-11-12: "show the low value so
           that user gets known that how much is he paying for what value"): only when opened for
           a facility's shortfall (Limit Monitoring). */
        ...(shortfall > 0
          ? [
              nf("shortfallToCover", "Shortfall to cover (₹)", {
                tip: "How far the facility's max loan amount is below its sanctioned amount at today's prices",
                compute: () => indian(shortfall),
                submit: false,
              }),
            ]
          : []),
        nf("collateralLines", "Collateral", {
          component: CollateralLines,
          default: [newLine(shortfall > 0 ? { shortfall } : {})],
          props: { master },
          wide: true,
          serialize: serializeLines,
          check: (v) => {
            // A security already on the sanction may be pledged again (human, 2026-11-12).
            return collateralProblem(v.collateralLines);
          },
        }),
        nf("addedValue", "Value pledged (₹)", {
          tip: "The total of each added line's quantity × collateral value",
          compute: (v) => valueTotal(v.collateralLines),
          format: (n) => indian(n),
          submit: false,
        }),
        nf("maxLoanAmount", "Max loan of the added collateral (₹)", {
          tip: "The total of each added line's quantity × collateral value × LTV ÷ 100",
          compute: (v) => maxTotal(v.collateralLines),
          format: (n) => indian(n),
          submit: false,
        }),
        ...(shortfall > 0
          ? [
              nf("shortfallLeft", "Shortfall left (₹)", {
                tip: "The shortfall less the max loan the added collateral brings; 0 once it is covered",
                compute: (v) => {
                  const m = maxTotal(v.collateralLines);
                  return m == null ? null : Math.max(0, Math.round((shortfall - m) * 100) / 100);
                },
                format: (n) => indian(n),
                submit: false,
              }),
            ]
          : []),
      ],
      {},
      { id: p.id },
      () => setModal({ type: "proposal", id: p.id }),
      3,
      "Save and Initiate Pledging",
      {
        title: "Add collateral and initiate pledging",
        message:
          "The collateral is added to the sanction in SAP and sent to TPI for pledging. It counts towards the sanction once TPI has pledged it and the checker approves it.",
        ok: "Confirm and Initiate Pledging",
      },
    );
  };
  /* Holdings on the same facility that have cleared the depository and are waiting to
     be confirmed — the only things that can stand in for a pledge being swapped out,
     because the lender can commit its own confirmation to the swap but not the DP's. */
  const substitutionOptions = (c) =>
    data.collateral
      .filter(
        (x) =>
          x.proposalId === c.proposalId &&
          x.id !== c.id &&
          x.status === "Pending" &&
          x.pledgeStage >= 3,
      )
      .map((x) => ({
        value: x.id,
        label: `${security(x.securityId)?.name} · ${x.quantity} units`,
      }));
  /*
   * Request a drawdown: the sanction is narrowed company code → product category →
   * customer → sanction, all from the approved sanctions LAS holds; picking one fills
   * the drawdown terms from it; each drawdown, as in SAP, is its own deal on its own terms,
   * so the maker may change them. Its collateral is shown, not typed again. The server
   * re-checks everything (drawdownRequest in server/services/commands/loans.mjs).
   */
  const drawdown = (pid = "") => {
    const NO_CODE = "—";
    const sanction = (id) => drawableSanctions.find((p) => p.id === id);
    const codeOf = (p) => p.companyCode || NO_CODE;
    const customerLabel = (p) => {
      if (p.partner) return `${unpadded(p.partner)} – ${p.partnerDesc || customer(p.customerId)?.name || ""}`;
      const c = customer(p.customerId);
      return [c?.customerCode, c?.name].filter(Boolean).join(" – ") || p.customerId;
    };
    const unique = (rows) => [...new Map(rows.map((o) => [o.value, o])).values()];
    // Each list holds only what the picks above it leave.
    const inCode = (v) => drawableSanctions.filter((p) => codeOf(p) === v.companyCode);
    const inProduct = (v) => inCode(v).filter((p) => p.productId === v.productId);
    const inCustomer = (v) => inProduct(v).filter((p) => p.customerId === v.customerId);
    const available = (v) => data.drawingPower?.[v.proposalId] ?? null;
    // The drawdown terms a sanction starts the form with.
    const termsFrom = (p) => ({
      // The sanction's start date (human, 2026-11-15: a drawdown may start before today); today when it has none.
      startDate: p?.startDate || localDay(),
      /* The 36th month's end from that start (human, 2026-11-18), or the sanction's end when sooner;
         the maker may change it. None until a sanction is picked. */
      endDate: p ? tenureEndDate(p.startDate || localDay(), { cap: p.endDate }) : "",
      // SAP's sanction holds no rate: then the maker enters it.
      rate: p?.rate ? `${p.rate}%` : "",
      // The sanction's frequency as SAP's code ("Monthly" → "01").
      // Stored as its name ("Monthly") or, from before, as SAP's code ("01"). A sanction without
      // one starts at Monthly (human, 2026-11-11); the maker can pick another.
      frequency: FREQUENCIES.find((o) => o.label === p?.frequency || o.value === p?.frequency)?.value || MONTHLY,
    });
    /* The Product Type the sanction's earlier drawdowns carry (human, 2026-11-13): a further
       drawdown inherits it and is offered no other (the server refuses any other); null for its
       first, which the maker picks. */
    const inherited = (proposalId) => sanctionDrawdownProduct(data.requests, proposalId);
    /* What picking a sanction does to the Product Type: its inherited one is filled in, with the
       repayment type it allows when it allows only one (a credit line: Bullet); a sanction with
       none clears an inherited one left from another, and keeps a pick of the maker's own. */
    const productFrom = (proposalId, v = {}) => {
      const own = inherited(proposalId);
      if (!own) return inherited(v.proposalId) ? { drawdownProduct: "", repaymentType: "", repaymentFreq: "" } : {};
      const options = REPAYMENT_TYPE_OPTIONS.filter((o) => o.value !== "04" && repaymentAllowed(own, o.value));
      const repaymentType = options.some((o) => o.value === v.repaymentType) ? v.repaymentType : options.length === 1 ? options[0].value : "";
      return { drawdownProduct: own.key, repaymentType, ...(repaymentType !== v.repaymentType && { repaymentFreq: "" }) };
    };
    const picked = sanction(pid);
    const MONTHLY = FREQUENCIES.find((o) => o.label === "Monthly").value;
    const initial = picked
      ? {
          companyCode: codeOf(picked),
          productId: picked.productId,
          customerId: picked.customerId,
          proposalId: picked.id,
          ...termsFrom(picked),
          ...productFrom(picked.id),
        }
      : {
          startDate: localDay(),
          frequency: MONTHLY,
          // 9990 when a drawable sanction is booked there; the rest is picked under it.
          companyCode: drawableSanctions.some((p) => codeOf(p) === DEFAULT_COMPANY_CODE) ? DEFAULT_COMPANY_CODE : "",
        };
    const linesOf = (v) =>
      (sanction(v.proposalId)?.collateralLines || []).map((l) => drawdownLine(l, new Map()));
    const lineSum = (lines, key) =>
      lines.length && lines.every((l) => l[key] != null) ? Math.round(lines.reduce((a, l) => a + l[key], 0) * 100) / 100 : null;
    return form(
      "Request a drawdown",
      "drawdownRequest",
      [
        nf("hSanction", "Sanction selection", { type: "heading" }),
        // Short codes narrow, the customer and the sanction wide (human, 2026-11-03).
        nf("companyCode", "Company code", {
          tip: "The SAP company code the sanction is booked in",
          size: "sm",
          options: () =>
            unique(
              drawableSanctions.map((p) => ({
                value: codeOf(p),
                label: p.companyCode || "Not booked in SAP",
              })),
            ),
          then: (_, v) => ({ productId: "", customerId: "", proposalId: "", ...termsFrom(null), ...productFrom("", v) }),
        }),
        nf("productId", "Product category", {
          tip: "The loan product the sanction was made for",
          options: (v) =>
            unique(inCode(v).map((p) => ({ value: p.productId, label: product(p.productId)?.name || p.productId }))),
          then: (_, v) => ({ customerId: "", proposalId: "", ...termsFrom(null), ...productFrom("", v) }),
        }),
        nf("customerId", "Customer details", {
          tip: "The borrower: the SAP business partner the sanction was made for",
          size: "lg",
          options: (v) => unique(inProduct(v).map((p) => ({ value: p.customerId, label: customerLabel(p) }))),
          then: (_, v) => ({ proposalId: "", ...termsFrom(null), ...productFrom("", v) }),
        }),
        nf("proposalId", "Sanction details", {
          tip: "An approved sanction: its SAP Sanction No and name",
          size: "lg",
          options: (v) =>
            inCustomer(v).map((p) => ({
              value: p.id,
              label: `${p.sanctionNo || p.id} – ${p.sanctionName || customer(p.customerId)?.name || p.id}`,
            })),
          then: (id, v) => ({ ...termsFrom(sanction(id)), ...productFrom(id, v) }),
        }),
        nf("hDrawdown", "Drawdown details", { type: "heading" }),
        /* The Product Type, picked on the drawdown (human, 2026-11-12), not on the sanction: it
           decides the repayment types offered below. SAP is sent 23A whatever is picked. */
        nf("drawdownProduct", "Product Type", {
          // Only the inherited one once the sanction has a drawdown (human, 2026-11-13).
          options: (v) => {
            const own = inherited(v.proposalId);
            return own ? DRAWDOWN_PRODUCT_OPTIONS.filter((o) => o.value === own.key) : DRAWDOWN_PRODUCT_OPTIONS;
          },
          placeholder: "Select Product Type",
          tip: "Term Loan: Bullet or EMI. Credit Line – Regular or Tranche Based: Bullet. A further drawdown takes the Product Type of the sanction's earlier drawdowns.",
          // A repayment type the new Product Type does not allow is cleared.
          then: (key, v) => (repaymentAllowed(productByKey(key), v?.repaymentType) ? {} : { repaymentType: "", repaymentFreq: "" }),
        }),
        nf("startDate", "Drawdown start date", {
          type: "date",
          check: (v) => {
            const p = sanction(v.proposalId);
            return p?.startDate && v.startDate && v.startDate < p.startDate
              ? `Cannot be before the sanction starts (${p.startDate.split("-").reverse().join("-")}).`
              : undefined;
          },
        }),
        nf("endDate", "Drawdown end date", {
          type: "date",
          check: (v) => {
            const p = sanction(v.proposalId);
            if (v.startDate && v.endDate && v.endDate < v.startDate) return "Cannot be before the start date.";
            return p?.endDate && v.endDate && v.endDate > p.endDate
              ? `Cannot be after the sanction ends (${p.endDate.split("-").reverse().join("-")}).`
              : undefined;
          },
        }),
        nf("amount", "Drawdown amount (₹)", {
          type: "amount",
          min: 1,
          minMessage: "Must be at least 1.",
          placeholder: "e.g. 5Cr, 25L, 10K",
          // Never more than the sanction may still draw (the server checks the same).
          check: (v) =>
            available(v) != null && v.amount > available(v)
              ? `Cannot exceed the ${indian(available(v), true)} this sanction may still draw.`
              : undefined,
        }),
        nf("interestCategory", "Interest category", {
          options: INTEREST_CATEGORIES,
          default: INTEREST_CATEGORIES[0].value,
        }),
        nf("rate", "Interest rate (%)", {
          type: "percent",
          placeholder: "e.g. 8.50",
          tip: "Filled in from the sanction. Above 0% and at most 50%, as a sanction's rate.",
          check: (v) =>
            v.rate === 0 ? "Must be above 0%." : v.rate > 50 ? "Cannot be more than 50%." : undefined,
        }),
        nf("frequency", "Frequency", { options: FREQUENCIES, tip: "How often interest is billed" }),
        nf("interestCalc", "Interest calc. method", { options: CALC_METHODS, default: CALC_METHODS[0].value }),
        nf("monthEnd", "Month end", {
          size: "sm",
          options: [
            { value: MONTH_END.no, label: "No" },
            { value: MONTH_END.yes, label: "Yes" },
          ],
          // Checked by default (human, 2026-11-18); the maker may set it to No.
          default: MONTH_END.yes,
        }),
        // Required, no default (human, 2026-11-06), as in the + Drawdown popup.
        // User Defined needs its own schedule grid, which only the + Drawdown popup has
        // (RepaymentSchedule.jsx): it is not offered here (human, 2026-11-06).
        nf("repaymentType", "Principal repayment type", {
          // Bullet, EMI, Repayment (human, 2026-11-11); Maturity (User Defined, "04") is not offered.
          // Only those the drawdown's Product Type allows (config/product-types.json).
          options: (v) => REPAYMENT_TYPE_OPTIONS.filter((o) => o.value !== "04" && repaymentAllowed(productByKey(v.drawdownProduct), o.value)),
          tip: "For a Maturity schedule of your own, use + Drawdown on Loan & Drawdowns.",
          // A new type starts its frequency afresh (Bullet has none).
          then: () => ({ repaymentFreq: "" }),
        }),
        // Repayment (Installment, "01") and EMI ("03") only: offered and required for those, empty otherwise.
        nf("repaymentFreq", "Principal repayment frequency", {
          options: (v) => (v.repaymentType === "01" || v.repaymentType === "03" ? REPAYMENT_FREQUENCIES : []),
          required: false,
          tip: "Repayment and EMI only: how often principal is repaid.",
          check: (v) => ((v.repaymentType === "01" || v.repaymentType === "03") && !v.repaymentFreq ? "Select one." : undefined),
        }),
        nf("hCollateral", "Collateral details", { type: "heading" }),
        nf("collateral", "Collateral", {
          component: DrawdownCollateral,
          props: { sanction },
          // The modal widens so every collateral column fits, as the application form does.
          wide: true,
          default: null,
          serialize: () => undefined,
        }),
        /* Totals only once every line has its figure (human, 2026-11-03): a line without one is
           no 0, so the total is left empty rather than understated. */
        nf("collateralTotal", "Total collateral value (₹)", {
          tip: "The total of each line's quantity × collateral value",
          compute: (v) => lineSum(linesOf(v), "total"),
          format: (n) => indian(n, true),
          submit: false,
        }),
        nf("maxEligible", "Max eligible loan amount (₹)", {
          tip: "The total of each line's quantity × collateral value × LTV ÷ 100",
          compute: (v) => lineSum(linesOf(v), "maxLoan"),
          format: (n) => indian(n, true),
          submit: false,
        }),
        nf("available", "Available to draw (₹)", {
          tip: "The lower of the sanctioned amount and the collateral's max loan, less what is drawn and what is waiting for approval",
          compute: (v) => available(v),
          format: (n) => indian(n, true),
          submit: false,
        }),
        // Fee/Charges, on their own tab as on the sanction form (human, 2026-10-29): posted on
        // the drawdown's TRM deal when the checker's Approve creates it (server: drawdownRequest
        // saves them in T005 under the Drawdown Request ID).
        nf("fees", "Fees & Charges", {
          tab: "Fees & Charges",
          component: FeeCharges,
          // A percentage fee is of the drawdown amount (human, 2026-11-04); the Date defaults to
          // the Drawdown Start Date.
          props: { highlightTotals: true, principalOf: (v) => v.amount, defaultDateOf: (v) => v.startDate, rangeOf: (v) => ({ from: v.startDate || "", to: v.endDate || "" }) },
          default: initialFees(),
          serialize: serializeFees,
          check: (v) => feeProblem(v.fees, { from: v.startDate || "", to: v.endDate || "" }),
        }),
      ],
      initial,
      // SAP's TRM product type for every drawdown: 23A (human, 2026-11-12).
      { productType: DRAWDOWN_PRODUCT_TYPE_CODE },
      undefined,
      3,
      "Create drawdown",
      undefined,
      undefined,
      undefined,
      // A drawdown is not requested while the customer's Bank account details are missing (forms/detailsGate.js).
      { kind: "bank", partnerOf: (v) => drawableSanctions.find((p) => p.id === v.proposalId)?.partner || "" },
    );
  };
  /* Receipts are created on Collections → Create Receipt (the maker's receipt
     workflow: several receipts per submission, then the checker's decision). */
  const receipt = () => go("collections");
  /* The checker's allocation of an approved receipt (Allocations → Receipts to be Allocated → Allocate): no second approval. */
  const allocateReceipt = (r) =>
    form(
      "Allocate receipt " + r.id,
      "receiptAllocate",
      [
        nf("principal", "Allocate surplus to principal", {
          type: "checkbox",
          default: true,
          hint: "Interest dues first, then principal using the configured allocation method.",
        }),
      ],
      {},
      { id: r.id },
      undefined,
      undefined,
      "Allocate",
    );
  /* The checker's rejection of a submitted receipt: the reason goes back to the maker. */
  const rejectReceipt = (r) =>
    form("Reject receipt " + r.id, "receiptReject", [remarks("reason", "Rejection remarks")], {}, { id: r.id }, undefined, undefined, "Reject");
  const returnReceipt = (r) =>
    form("Push back receipt " + r.id, "receiptReturn", [remarks("reason", "Pushback remarks")], {}, { id: r.id }, undefined, undefined, "Push Back");
  const securityForm = (s = {}) =>
    form(
      s.id ? "Update security & market price" : "Add approved security",
      "securitySave",
      [
        nf("name", "Security name"),
        nf("isin", "ISIN / identifier"),
        nf("classId", "SAP class ID"),
        nf("type", "Asset class", {
          options: [
            "Equity",
            "Equity MF",
            "Debt MF",
            "Insurance",
            "Fixed Deposit",
            "Bank Guarantee",
          ],
        }),
        nf("price", "Market price / NAV (₹)", { type: "number", min: 0.001 }),
        nf("priceDate", "Valuation date", { type: "date", default: day() }),
        nf("issuer", "Issuer / AMC", {
          hint: "Lines sharing an issuer are one exposure for the concentration cap.",
        }),
        nf("group", "SEBI classification", {
          options: ["Group 1", "Group 2", "Group 3"],
          default: "Group 1",
          hint: "Above the Group 1 threshold, only Group 1 shares carry cover.",
        }),
        nf("eligible", "Approved for lending", {
          type: "checkbox",
          default: true,
        }),
      ],
      s,
      s.id ? { id: s.id } : {},
    );
  const advance = (p) => {
    if ([31, 50].includes(p.stage))
      form(
        p.stage === 31 ? "Record fee collection" : "Record signed agreement",
        "proposalAdvance",
        [
          nf(
            "reference",
            p.stage === 31
              ? "Fee receipt reference"
              : "Signed agreement reference",
          ),
        ],
        {},
        { id: p.id },
      );
    else
      form(
        // Stage 30 is approved from the application itself (ApproveButton), not here. 10 and 20 go to the checker.
        [10, 20].includes(p.stage) ? "Send to checker" : "Advance application",
        "proposalAdvance",
        [
          // Optional (2026-11-23): nothing is needed to send an application to the checker.
          nf("reference", "Review notes (optional)", {
            required: false,
          }),
        ],
        {},
        { id: p.id },
      );
  };
  const approveRequest = (r) =>
    form(
      "Review " + r.type.toLowerCase() + " request",
      "requestDecide",
      [
        nf("decision", "Decision", {
          options: ["Approve", "Reject"],
          default: "Approve",
        }),
        // Remarks are optional to approve and required to reject.
        remarks("reason", "Remarks", { when: (v) => v.decision === "Reject" }),
      ],
      {},
      { id: r.id },
    );
  return { newCustomer, newProposal, portalProposal, editProposal, addCollateral, substitutionOptions, drawdown, receipt, allocateReceipt, rejectReceipt, returnReceipt, securityForm, advance, approveRequest };
}
