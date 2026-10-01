/*
 * The form definitions behind each workflow button. Each opens the shared form modal;
 * submitting it runs the named command through the API.
 */
import { getBusinessPartners, getCompanyCodes } from "../api/endpoints.js";
import { indian, maxLoanAmount } from "../utils/amount.js";
import { day } from "../utils/format.js";
import { CollateralLines, ltv, newLine, units } from "./CollateralLines.jsx";
import { nf } from "./fields.js";
/* Collateral type (as the loan application names it) → the securities master's type. */
const SECURITY_TYPE = {
  "Equity Shares": "Equity",
  "Equity MF": "Equity MF",
  "Debt MF": "Debt MF",
};
/* Collateral type → the settings key holding its policy LTV, each line's default. */
/* A numeric SAP number as SAP's own screens show it, without the leading zeros its
   ALPHA conversion stores ("0300000123" → "300000123"). Display only: the stored
   value is what is submitted. */
export const unpadded = (n) => (/^\d+$/.test(n) ? n.replace(/^0+(?=\d)/, "") : n);
const POLICY_LTV = {
  "Equity Shares": "equityLtv",
  "Equity MF": "equityMfLtv",
  "Debt MF": "debtLtv",
};
export function workflowForms(workspace) {
  const { customer, data, facilityOptions, form, options, security, setModal } =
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
  /* The loan application: three sections, three fields to a row, and only these
     fields. Company code and customer are SAP's lists (companyCodeSet and
     businessPartnerSet), read each time the form opens; the customer's type follows
     from the business partner chosen, and the max loan amount is always the total of each collateral
     line's value × its own LTV ÷ 100 — none of them can be typed. The sanction
     number is assigned on save and shown on the application afterwards. */
  /* Collateral lines: value is quantity × the security's master price, to the paisa;
     the collateral value is their total, null until every line is complete. */
  const lineValue = (l) => {
    const s = security(l.securityId);
    return s && l.quantity
      ? Math.round(l.quantity * s.price * 100) / 100
      : null;
  };
  const lineTotal = (lines) =>
    lines.length && lines.every((l) => lineValue(l) != null)
      ? Math.round(lines.reduce((t, l) => t + lineValue(l), 0) * 100) / 100
      : null;
  /* Max loan: each line at its own LTV, totalled; null until every line has both. */
  const lineMax = (l) => maxLoanAmount(lineValue(l), l.ltvPercent);
  const maxTotal = (lines) =>
    lines.length && lines.every((l) => lineMax(l) != null)
      ? Math.round(lines.reduce((t, l) => t + lineMax(l), 0) * 100) / 100
      : null;
  const collateralProblem = (lines) => {
    if (!lines.length) return "Add at least one collateral.";
    for (const [i, l] of lines.entries()) {
      const n = `Line ${i + 1}: `;
      if (!l.collateralType) return n + "select a collateral type.";
      if (!l.securityId) return n + "select a security.";
      if (!l.quantity)
        return n + "enter a quantity above zero (up to 3 decimals).";
      if (l.ltvPercent == null) return n + "enter an LTV between 0 and 100%.";
      if (lines.findIndex((x) => x.securityId === l.securityId) !== i)
        return n + `${security(l.securityId)?.name} is already listed.`;
    }
  };
  /* Blended LTV: the max loan as a share of the collateral value, as the server
     stores it. */
  const blendedLtv = (lines) => {
    const total = lineTotal(lines),
      max = maxTotal(lines);
    return total && max != null ? Math.round((max / total) * 10000) / 100 : null;
  };
  const newProposal = () => {
    /* The business partners as SAP returned them, by BP number, so the customer type
       can be read from the one chosen. Filled when the Customer list loads. */
    const partners = new Map();
    return form(
      "New loan application",
      "proposalCreate",
      [
        nf("hCustomer", "Customer and application details", { type: "heading" }),
        // SAP's company codes; the code is submitted, its name shown beside it.
        nf("companyCode", "Company code", {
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
          load: () =>
            getBusinessPartners().then((r) =>
              r.records.map((p) => {
                partners.set(p.partner, p);
                const shown = unpadded(p.partner);
                return {
                  value: p.partner,
                  label: p.name ? `${shown} – ${p.name}` : shown,
                };
              }),
            ),
          empty: "SAP returned no customers.",
          check: (v) =>
            v.partner && !partners.get(v.partner)?.customerType
              ? "SAP does not record this partner as an individual or an organization."
              : undefined,
        }),
        nf("customerType", "Customer type", {
          compute: (v) => partners.get(v.partner)?.customerType,
        }),
        nf("hLoan", "Loan application details", { type: "heading" }),
        nf("requested", "Requested amount (₹)", {
          type: "amount",
          min: 1,
          minMessage: "Must be at least ₹1.",
          placeholder: "e.g. 20,00,000 or 20L",
        }),
        nf("startDate", "Start date", { type: "date", default: day() }),
        nf("endDate", "End date", {
          type: "date",
          check: (v) =>
            v.startDate && v.endDate && v.endDate < v.startDate
              ? "Cannot be before the start date."
              : undefined,
        }),
        // The application's existing penalCharges; the server caps it at 50%.
        nf("penalCharges", "Penal interest (%)", {
          type: "percent",
          placeholder: "e.g. 2%",
          check: (v) =>
            v.penalCharges > 50 ? "Cannot be more than 50%." : undefined,
        }),
        nf("hCollateral", "Collateral details", { type: "heading" }),
        nf("collateralLines", "Collateral", {
          component: CollateralLines,
          default: [newLine()],
          props: {
            types: Object.keys(SECURITY_TYPE),
            securitiesFor: (type) =>
              data.securities.filter(
                (s) => s.eligible && s.type === SECURITY_TYPE[type],
              ),
            security,
            ltvFor: (type) => data.settings[POLICY_LTV[type]],
          },
          wide: true,
          serialize: (lines) =>
            lines.map((l) => ({
              collateralType: l.collateralType,
              securityId: l.securityId,
              quantity: units(l.quantity),
              ltvPercent: ltv(l.ltvPercent),
            })),
          check: (v) => collateralProblem(v.collateralLines),
        }),
        nf("collateralValue", "Collateral value (₹)", {
          compute: (v) => lineTotal(v.collateralLines),
          format: (n) => indian(n, true),
        }),
        nf("ltvPercent", "LTV (%)", {
          compute: (v) => blendedLtv(v.collateralLines),
          format: (n) => n + "%",
        }),
        nf("maxLoanAmount", "Max loan amount (₹)", {
          compute: (v) => maxTotal(v.collateralLines),
          format: (n) => indian(n, true),
        }),
      ],
      {},
      // No loan type input: every application from this form is an LAS loan.
      { loanType: "LAS" },
      (r) => setModal({ type: "proposal", id: r.id }),
      3,
    );
  };
  const addCollateral = (pid = "") =>
    form("Add collateral & initiate pledge", "collateralAdd", [
      nf("proposalId", "Application / facility", {
        options: data.proposals
          .filter((p) => ![90, 99].includes(p.stage))
          .map((p) => ({
            value: p.id,
            label: `${p.id} · ${customer(p.customerId)?.name}`,
          })),
        default: pid,
      }),
      nf("securityId", "Approved security", {
        options: options(data.securities.filter((s) => s.eligible)),
      }),
      nf("quantity", "Quantity / units", { type: "number", min: 0.001 }),
      nf("depository", "Depository / registrar", {
        options: ["NSDL", "CDSL", "RTA"],
        default: "NSDL",
      }),
      nf("reference", "Pledge instruction reference"),
      nf("expiry", "Collateral expiry", {
        type: "date",
        default: "2027-09-30",
      }),
    ]);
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
  const drawdown = (pid = "") =>
    form("Request a drawdown", "drawdownRequest", [
      nf("proposalId", "Facility", { options: facilityOptions, default: pid }),
      nf("amount", "Drawdown amount (₹)", { type: "number", min: 1 }),
      nf("reference", "Beneficiary / bank reference"),
    ]);
  const receipt = (pid = "") =>
    form("Record a receipt", "receiptCreate", [
      nf("proposalId", "Facility", { options: facilityOptions, default: pid }),
      nf("amount", "Cash received (₹)", { type: "number", min: 0.01 }),
      nf("tds", "TDS amount (₹)", { type: "number", min: 0, default: 0 }),
      nf("reference", "Unique bank reference"),
      nf("principal", "Allocate surplus to principal", {
        type: "checkbox",
        default: true,
        hint: "Interest dues first, then principal using the configured allocation method.",
      }),
    ]);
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
        // Stage 30 is approved from the application itself (ApproveButton), not here.
        "Advance application",
        "proposalAdvance",
        [
          nf("reference", "Review notes", {
            required: false,
            default: `Reviewed ${data.stages[p.stage]}`,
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
        nf("reason", "Review / rejection reason", { required: false }),
      ],
      {},
      { id: r.id },
    );
  return { newCustomer, newProposal, addCollateral, substitutionOptions, drawdown, receipt, securityForm, advance, approveRequest };
}
