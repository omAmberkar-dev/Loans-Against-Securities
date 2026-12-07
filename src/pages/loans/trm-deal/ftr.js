// FTR_DISPLAY screen model of a transaction: the header block, the tab strip in SAP's order and the group boxes of each tab, derived
// from the NIIF Transaction set with its _Flow. Ported from SAP Reporting (D:\SAP Tool\SAP - Reporting, src/pages/trm-deal/ftr.js,
// 2026-10-30) for the Drawdown No pop-up; keep the two in step. SAP shows a different screen per product category (L-848): money
// market (550: 26A, 26M, 35B and the LAS loan types) is "Display Interest Rate Instrument"; stock, investment fund and bond (10, 20,
// 40) are "Display Stock / Investment Fund / Bond"; convertible bond (70: 26H) is the older "Display Security Transaction" with its
// own Trading Data tab. Layout, labels and number formats follow SAP; dates are LAS's DD/MM/YYYY. Values the service does not
// deliver are left out.
import { date as dmy } from "../../../utils/format.js";

const TAB = {
  structure: { id: "structure", label: "Structure", title: "Structure" },
  trading: { id: "trading", label: "Trading Data", title: "Trading Data" },
  admin: { id: "admin", label: "Administr.", title: "Admin." },
  otherflows: { id: "otherflows", label: "Other Flows", title: "Other Flows" },
  payment: {
    id: "payment",
    label: "Payment Details",
    title: "Payment Details",
  },
  cashflow: { id: "cashflow", label: "Cash Flow", title: "Cash Flow" },
  status: { id: "status", label: "Status", title: "Status" },
};
/** SAP's main tabs of a securities transaction, in SAP's order (Memos and Partner Assignment left out on request, 2026-10-17). */
export const TAB_ORDER = [
  TAB.structure,
  TAB.admin,
  TAB.otherflows,
  TAB.payment,
  TAB.cashflow,
  TAB.status,
];
// Money market product types whose SAP tab strip has no Other Flows (product type customizing): 26A and 26M. The
// others have it: 35B, and the LAS loan types, whose drawdowns carry fees as other flows (human, 2026-11-03).
const MONEY_MARKET_NO_OTHER_FLOWS = new Set(["26A", "26M"]);

/** Which FTR_DISPLAY screen SAP opens for the transaction: kind, the title's object name and the tabs. */
export function layoutOf(d) {
  if (d.FinancialInstrProductCategory === "550") {
    // Int.Rate.Adj. and FX Rate Adj. are not delivered by the service; Memos and Partner Assignment stay out as for securities.
    return {
      kind: "moneyMarket",
      name: "Interest Rate Instrument",
      tabs: [
        TAB.structure,
        TAB.admin,
        ...(MONEY_MARKET_NO_OTHER_FLOWS.has(d.FinancialInstrumentProductType)
          ? []
          : [TAB.otherflows]),
        TAB.payment,
        TAB.cashflow,
        TAB.status,
      ],
    };
  }
  if (d.FinancialInstrProductCategory === "70") {
    return {
      kind: "security",
      classic: true,
      name: "Security Transaction",
      tabs: [
        TAB.structure,
        TAB.trading,
        { ...TAB.admin, label: "Administration", title: "Administration" },
        TAB.otherflows,
        TAB.payment,
        TAB.cashflow,
        TAB.status,
      ],
    };
  }
  return {
    kind: "security",
    classic: false,
    name: d.FinInstrProductCategoryName || "Security Transaction",
    tabs: TAB_ORDER,
  };
}

// SAP's own grouping (1,000,000.00), not the workspace's en-IN lakh grouping: the modal is compared figure by figure with FTR_DISPLAY.
const formats = {};
const sapNumber = (value, min, max) =>
  value === null ||
  value === undefined ||
  value === "" ||
  !Number.isFinite(Number(value))
    ? ""
    : (formats[`${min}|${max}`] ??= new Intl.NumberFormat("en-US", {
        minimumFractionDigits: min,
        maximumFractionDigits: max,
      })).format(Number(value));
export const amount = (value) => sapNumber(value, 2, 2);
/** "1,000,000.00-" for an outgoing amount, as SAP's grids show it. */
export const signed = (value, sign) => {
  const text = amount(Math.abs(Number(value)));
  return text && sign === "-" ? `${text}-` : text;
};
export const units = (value) => sapNumber(value, 0, 3);
/** Unit-quoted price as entered: 100, 61.67101581325. */
export const price = (value) => sapNumber(value, 0, 14);
/** Market price from the rate table, SAP's 14 decimals: 100.00000000000000. */
export const marketPrice = (value) => sapNumber(value, 14, 14);
export const percent = (value) => Number(value || 0).toFixed(7);
export const date = (value) => (value ? dmy(value) : "");
export const stripZeros = (value) =>
  String(value ?? "").replace(/^0+(?=\d)/, "");
const time = (value) => (value && value !== "00:00:00" ? value : "");
const pair = (code, name) => [code || "", name || ""];
const join = (parts, separator = " ") => parts.filter(Boolean).join(separator);

/** Header block of every FTR_DISPLAY securities screen. */
export const headerOf = (d) => ({
  companyCode: pair(d.CompanyCode, d.CompanyCodeName),
  transaction: stripZeros(d.FinancialTransaction),
  securityClass: pair(stripZeros(d.SecurityClass), d.SecurityClassName),
  activity: pair(d.ActiveActivity, d.ActivityCategoryName),
  transactionType: pair(d.FinancialInstrTransactionType, d.TransactionTypeName),
});

/** The partner as SAP prints it beside the number: "AXIS BANK LIMITED / Pandurang Badhkar Marg, Worli / MUMBAI 400025". */
export const partnerOf = (d) => ({
  number: stripZeros(d.Counterparty),
  text: join(
    [
      d.CounterpartyName,
      join([d.CounterpartyStreet, d.CounterpartyHouseNumber]),
      join([d.CounterpartyCity, d.CounterpartyPostalCode]),
    ],
    " / ",
  ),
});

/** Flows of the active activity: FTR_DISPLAY lists those only, never the flows a later activity replaced. */
export const activeFlowsOf = (d) =>
  (d._Flow || [])
    .filter(
      (f, _, all) =>
        String(f.FinancialInstrumentActivity ?? "") === activeActivityOf(d, all),
    )
    .toSorted(
      (a, b) =>
        String(a.FinTransFlowPaymentDate).localeCompare(
          String(b.FinTransFlowPaymentDate),
        ) || Number(a.FinTransFlowNumber) - Number(b.FinTransFlowNumber),
    );
/** The active activity: the deal's own, else (a deal read from LAS's services, which do not
    name it) the latest activity its flows carry, so a replaced activity's flows are not listed twice. */
function activeActivityOf(d, flows) {
  if (d.ActiveActivity) return String(d.ActiveActivity);
  const numbers = flows.map((f) => Number(f.FinancialInstrumentActivity)).filter(Number.isFinite);
  return numbers.length ? String(Math.max(...numbers)) : String(flows[0]?.FinancialInstrumentActivity ?? "");
}

/*
 * The Cash Flow tab's rows (human, 2026-11-05: "the cash flow tab ... should be filled"). SAP's
 * Transaction set carries every column; the TreasuryFlow service a drawdown is read from has no
 * calculation period or rate, so for an interest flow they are worked out as FTR_DISPLAY shows
 * them: the period runs from the previous interest payment (the first from the start of term,
 * else the disbursement) to this one, at the deal's interest rate. A value SAP gave is kept.
 */
const INTEREST_CATEGORY = "20";
const isInterestFlow = (f) =>
  String(f.FinTransFlowCategory ?? "").trim() === INTEREST_CATEGORY ||
  String(f.FinTransFlowType ?? "").trim() === "1200";
export function cashFlowRowsOf(d) {
  const flows = activeFlowsOf(d);
  const paidOut = flows.find((f) => String(f.FinTransFlowCategory ?? "").trim() === "10");
  let from = d.TermStartDate || paidOut?.FinTransFlowPaymentDate || "";
  return flows.map((f) => {
    if (!isInterestFlow(f)) return f;
    const row = {
      ...f,
      CalculationPeriodStartDate: f.CalculationPeriodStartDate || from,
      CalculationPeriodEndDate: f.CalculationPeriodEndDate || f.FinTransFlowPaymentDate || "",
      ConditionPercentageRate:
        f.ConditionPercentageRate ?? (d.InterestRate == null || d.InterestRate === "" ? undefined : d.InterestRate),
    };
    from = row.CalculationPeriodEndDate || from;
    return row;
  });
}
/** A rate as SAP prints it, blank when there is none (never 0.0000000 on a flow with no rate). */
export const rateText = (value) =>
  value == null || value === "" || !Number.isFinite(Number(value)) ? "" : percent(value);

/** A deal's calculated penal charges (GET /api/sap/penal-charges) as flows in the deal's own shape, one per month's period: calculated, never posted. */
export const penalFlowsOf = (penal) =>
  penal?.available
    ? (penal.lines || [])
        .filter((l) => Number(l.amount) > 0)
        .map((l, i) => ({
          calculated: true,
          FinancialInstrumentActivity: "",
          FinTransFlowCreationDate: "",
          FinTransFlowCreationTime: "",
          FinTransFlowNumber: `PENAL-${i + 1}`,
          FinTransFlowCategory: "90",
          FinTransFlowType: penal.flowType,
          FinTransFlowTypeName: penal.flowName,
          FinTransFlowPaytAmt: l.amount,
          FinTransFlowPaytAmtCrcy: "INR",
          FinTransFlowPaytAmtDirection: "+",
          FinTransFlowPaymentDate: l.to,
          CalculationPeriodStartDate: l.from,
          CalculationPeriodEndDate: l.to,
        }))
    : [];

/** Other Flows tab: additional flows (flow category 90). */
export const otherFlowsOf = (d) =>
  activeFlowsOf(d).filter((f) => f.FinTransFlowCategory === "90");

/** Structure tab: Contract Conclusion, Partner, Securities. */
export function structureOf(d) {
  const flows = activeFlowsOf(d),
    flow = flows.find((f) => f.FinTransFlowCategory === "10") || flows[0];
  const priced = Boolean(d.SpotPriceDate);
  return {
    conclusion: {
      date: d.ContractDate,
      time: time(d.ContractTime),
      zone: d.ContractTimeZone || "",
      trader: d.Trader || "",
      contactPerson: d.ContactPerson || "",
      externalReference: d.ExternalReference || "",
    },
    partner: partnerOf(d),
    securities: {
      flowType: flow
        ? pair(flow.FinTransFlowType, flow.FinTransFlowTypeName)
        : ["", ""],
      account: pair(d.SecurityAccount, d.SecurityAccountName),
      valuationClass: d.FinancialInstrValClassName || "",
      positionDate: d.FinTransPositionValueDate,
      calculationDate: d.CalculationDate,
      paymentDate: d.FinTransFlowPaymentDate,
      units: units(d.FinTransTradedNumberOfUnits),
      price: price(d.FinTransTrdPriceCrcyUnitRate),
      priceCurrency: d.FinTransTradedPriceCrcyUnit || "",
      marketPrice: priced ? marketPrice(d.SpotPrice) : "",
      marketPriceCurrency: priced ? d.SpotPriceCurrency || "" : "",
      marketValue: amount(d.MarketValue),
      marketValueCurrency: d.QuotationCurrency || d.PaymentCurrency || "",
      origin: priced ? `Rate Table ${date(d.SpotPriceDate)}` : "",
      paymentAmount: amount(d.PaymentAmount),
      paymentCurrency: d.PaymentCurrency || "",
      exchange: d.SecurityExchange || "",
    },
  };
}

/** Administration tab: Position Assignment and Assignment. */
export const adminOf = (d) => ({
  portfolio: pair(d.Portfolio, d.PortfolioName),
  valuationClass: d.FinancialInstrValClassName || "",
  assignment: d.FinancialInstrumentAssignment || "",
  reference: d.FinancialInstrumentReference || "",
  characteristic: d.FinancialInstrCharacteristic || "",
  businessPlace: d.BusinessPlace || "",
  authorizationGroup: d.FinTransAuthorizationGroup || "",
});

/** SAP's "Post.Stat." column: the posting block reason when one blocks the flow (3 "Activity does not allow posting"), else the status text. */
export const postingText = (f) =>
  Number(f.FinTransFlowPostingBlkgReason)
    ? f.FinTransFlowPostingBlkgRsnName || ""
    : f.FinTransFlowPostingStatusName || "";
const signedValue = (f) =>
  (f.FinTransFlowPaytAmtDirection === "-" ? -1 : 1) *
  (Number(f.FinTransFlowPaytAmt) || 0);
/** The total line under the flows: the signed sum per payment currency, "1,000,000.00-". */
export function flowTotals(rows) {
  const by = new Map();
  for (const f of rows)
    by.set(
      f.FinTransFlowPaytAmtCrcy,
      Math.round(
        ((by.get(f.FinTransFlowPaytAmtCrcy) || 0) + signedValue(f)) * 100,
      ) / 100,
    );
  return [...by].map(([currency, total]) => ({
    currency,
    text: signed(total, total < 0 ? "-" : ""),
  }));
}

/** Status tab: Correspondence, Activity, Transaction. A zero previous activity and an unchanged deal are blank in SAP. */
export const statusOf = (d) => ({
  confirmation: pair(d.ConfirmationStatus, d.ConfirmationStatusName),
  counterconfirmation: pair(
    d.CounterconfirmationStatus,
    d.CounterconfirmationStatusName,
  ),
  activityCategory: pair(d.ActivityCategory, d.ActivityCategoryName),
  activityStatus: pair(d.ActivityStatus, d.ActivityStatusName),
  previousActivity: Number(d.PreviousActivity)
    ? String(Number(d.PreviousActivity))
    : "",
  entered: [
    d.ActivityEnteredBy || "",
    date(d.ActivityEnteredOn),
    time(d.ActivityEnteredAt),
    d.ActivityFunctionName || "",
  ],
  processingCategory: pair(
    d.FinTransProcessingCategory,
    d.FinTransProcessingCategoryName,
  ),
  status: pair(d.FinancialInstrumentStatus, d.FinancialInstrumentStatusName),
  activeActivity: d.ActiveActivity || "",
  releaseStatus: pair(d.FinTransReleaseStatus, d.FinTransReleaseStatusName),
  created: [
    d.CreatedByUser || "",
    date(d.FinTransCreationDate),
    time(d.FinTransCreationTime),
  ],
  changed: d.LastChangedByUser
    ? [
        d.LastChangedByUser,
        date(d.LastChangeDate),
        time(d.FinInstrumentLastChangedTime),
      ]
    : ["", "", ""],
});

// Money market (Interest Rate Instrument) screen. The list-box texts are the ones FTR_DISPLAY shows on NIIF for each stored code
// (read off the screens, 2026-10-20, L-848); a code without a known text is shown as stored.
const INCLUSIVE = {
  "": "Start Included",
  X: "End Included",
  Y: "Start and End Included",
  Z: "Start and End Excluded",
};
const ROUNDING = {
  "": "Round to the Nearest",
  "-": "Round Down",
  "+": "Round Up",
  H: "Round Down If 5",
};
const FREQUENCY_UNITS = { 0: "Months", 1: "Days", 2: "Weeks", 4: "Years" };
// Interest calculation methods: SAP domain SZBMETH.
const CALCULATION_METHODS = {
  1: "360E/360",
  B: "360E/365",
  L: "360/360 (German)",
  F: "360/360 (ISDA)",
  H: "360/365 (ISDA)",
  7: "360/360",
  2: "act/360",
  E: "act/364",
  3: "act/365",
  R: "act/365.25",
  4: "act/366",
  M: "act/365P",
  5: "act/actP (ICMA)",
  6: "act/actY (ISDA)",
  G: "act/actE (AFB)",
  Q: "act/actEP (AFB)",
  N: "act/365L",
  S: "act/365Y",
  A: "actW/252",
  D: "365/360",
  C: "365/365",
  I: "360E/actY",
  8: "30,42E/360",
  9: "*365.25/360",
  P: "1/1",
  J: "m+act/360",
  K: "m+30/360",
  T: "act/act[M]",
  U: "actW/actW[M]",
};
const textOf = (texts, code) => texts[code ?? ""] ?? String(code ?? "");
/** "2026-07-14" plus whole months, the day kept or cut to the month's last day. */
function addMonths(iso, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  if (!match) return "";
  const index = Number(match[1]) * 12 + Number(match[2]) - 1 + months,
    year = Math.floor(index / 12),
    month = (index % 12) + 1;
  const day = Math.min(
    Number(match[3]),
    new Date(Date.UTC(year, month, 0)).getUTCDate(),
  );
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** SAP's Frequency list box: At End of Term; for a 1-month rhythm On Last Day of Month, Monthly (first due date one month after
 *  the start) or On First Day of Month; anything else is Manual Input, which also shows the item's dates. */
export function frequencyOf(d) {
  const count = Number(d.InterestFrequency) || 0,
    unit = String(d.InterestFrequencyUnit ?? "0");
  if (!count) return { label: "At End of Term", manual: false, every: null };
  const every = [String(count), textOf(FREQUENCY_UNITS, unit)],
    dueDate = d.InterestDueDate || "";
  if (count === 1 && unit === "0") {
    if (d.InterestDueMonthEnd === "X")
      return { label: "On Last Day of Month", manual: false, every };
    if (dueDate && dueDate === addMonths(d.TermStartDate, 1))
      return { label: "Monthly", manual: false, every };
    if (/-01$/.test(dueDate))
      return { label: "On First Day of Month", manual: false, every };
  }
  return {
    label: "Manual Input",
    manual: true,
    every,
    validFrom: d.InterestValidFrom,
    dueDate,
    calculationDate: d.InterestCalculationDate,
  };
}

/** Header block of the Interest Rate Instrument screen: product type instead of the security class. */
export const moneyMarketHeaderOf = (d) => ({
  companyCode: pair(d.CompanyCode, d.CompanyCodeName),
  transaction: stripZeros(d.FinancialTransaction),
  productType: pair(d.FinancialInstrumentProductType, d.ProductTypeName),
  activity: pair(d.ActiveActivity, d.ActivityCategoryName),
  transactionType: pair(d.FinancialInstrTransactionType, d.TransactionTypeName),
});

/** Structure tab of the Interest Rate Instrument: Invest, Term, Interest Structure, Repayment Structure, Contract Conclusion. */
export function moneyMarketOf(d) {
  // The invested amount is the first flow of the active activity (1100 Loan Given: Disbursement on NIIF).
  const flow = activeFlowsOf(d)[0];
  const interestCategory =
    d.InterestCategory === "0" || d.InterestCategory === "2"
      ? "Fixed"
      : d.InterestCategoryName || d.InterestCategory || "";
  const repayment = d.RepaymentConditionTypeName || "";
  return {
    partner: partnerOf(d),
    invest: {
      flowType: flow
        ? pair(flow.FinTransFlowType, flow.FinTransFlowTypeName)
        : ["", ""],
      amount: flow ? amount(flow.FinTransFlowPaytAmt) : "",
      direction: flow?.FinTransFlowPaytAmtDirection || "",
      currency: flow?.FinTransFlowPaytAmtCrcy || "",
      rounding: textOf(ROUNDING, d.FinTransRoundingCategory),
    },
    term: {
      start: d.TermStartDate,
      end: d.TermEndDate,
      inclusive: textOf(INCLUSIVE, d.TermInclusiveCode),
      category: d.TermEndDate ? "Fixed Term" : "",
    },
    interest: d.InterestConditionType
      ? {
          category: interestCategory,
          rate: percent(d.InterestRate),
          method: textOf(CALCULATION_METHODS, d.InterestCalculationMethod),
          frequency: frequencyOf(d),
          conditionType: pair(
            d.InterestConditionType,
            d.InterestConditionTypeName,
          ),
          conditionGroup: d.InterestConditionGroup || "",
        }
      : null,
    repayment: d.RepaymentConditionType
      ? {
          method: /final/i.test(repayment) ? "Final Repayment" : repayment,
          conditionType: pair(d.RepaymentConditionType, repayment),
        }
      : null,
    conclusion: {
      date: d.ContractDate,
      time: time(d.ContractTime),
      zone: d.ContractTimeZone || "",
      contactPerson: d.ContactPerson || "",
      mic: d.MarketIdentifierCode || "",
      trader: d.Trader || "",
      externalReference: d.ExternalReference || "",
    },
  };
}

/** Administr. tab of the Interest Rate Instrument: Position Assignment, Additional Fields, Authorization. */
export const moneyMarketAdminOf = (d) => ({
  facility: d.TreasuryFacility || "",
  portfolio: pair(d.Portfolio, d.PortfolioName),
  guarantor: stripZeros(d.FinancialInstrumentGuarantor),
  financeProject: d.TreasuryFinanceProject || "",
  valuationClass: d.FinancialInstrValClassName || "",
  assignment: d.FinancialInstrumentAssignment || "",
  reference: d.FinancialInstrumentReference || "",
  characteristic: d.FinancialInstrCharacteristic || "",
  cfiCode: d.ClassificationOfFinInstr || "",
  productId: d.UniqueProductIdentifier || "",
  reportTrackingNumber: d.ReportTrackingNumber || "",
  businessPlace: d.BusinessPlace || "",
  authorizationGroup: d.FinTransAuthorizationGroup || "",
});

/** Status tab of the Interest Rate Instrument: the activity shows who last changed it instead of the previous activity. */
export const moneyMarketStatusOf = (d) => ({
  ...statusOf(d),
  activityChanged: d.ActivityChangedBy
    ? [
        d.ActivityChangedBy,
        date(d.ActivityChangedOn),
        time(d.ActivityChangedAt),
      ]
    : ["", "", ""],
});
