/*
 * Depository pledge lifecycle, modelled on CDSL's published LAS flow: the borrower
 * consents to holdings being shared, the lender reads holdings against PAN + BO ID,
 * the borrower picks securities, the lender raises the pledge, the borrower confirms
 * by OTP, and the borrower's own Depository Participant approves it last. Only that
 * final DP approval turns collateral into cover, which is why `status` stays
 * "Pending" until then — a DP can and does reject.
 */
export const pledgeStages = [
  "Consent pending",
  "Holdings verified",
  "Pledge requested",
  "Awaiting DP approval",
];
export const PLEDGE_FINAL = pledgeStages.length - 1;
export const stages = {
  10: "Application created",
  20: "Credit assessment",
  // Approved by the checker, waiting for the customer's signed agreement and TPI's pledge (src/utils/sanctionAgreement.js).
  25: "Agreement & pledging",
  30: "Sanction approval",
  31: "Fee collection",
  40: "KYC checks",
  50: "Agreement",
  60: "Pledge confirmation",
  70: "Ready for disbursement",
  80: "Active",
  // A loan closure under way (src/utils/closure.js CLOSING_STAGE); the SAP read sets it once the closure table exists.
  85: "Closing",
  90: "Closed",
  99: "Rejected",
};
/* Product category (ZPROD_CAT): the one list behind the sanction's product category
   and the loan application's collateral category, so the two can never disagree. */
export const productCategories = ["Equity Shares", "Equity MF", "Debt MF"];
/*
 * A new, empty workspace: LAS's own configuration (policy settings, the loan products and
 * their SAP codes) and no records. There is no sample data (human, 2026-10-13): every
 * application, drawdown and customer comes from SAP or is created against it. The test
 * suite's sample workspace is tests/helpers/sample-workspace.mjs.
 */
export function seed() {
  const workspace = {
    version: 1,
    // Matches POLICY_VERSION in services/policy.mjs; see `migrate` there.
    policyVersion: 3,
    counters: { customerCode: 0 },
    settings: {
      company: "Fourth Signal",
      debtLtv: 90,
      equityLtv: 50,
      equityMfLtv: 50,
      insuranceLtv: 80,
      priceMaxAge: 3,
      marginDays: 3,
      dayBasis: 365,
      allocation: "FIFO",
      // The lender's own demat account: entered under Settings, none until then.
      lenderDemat: "",
      holidays: [],
      /*
       * Initial vs maintenance lending value. The LTVs above are the *initial* level —
       * the most that may be drawn. A facility is only called once exposure passes the
       * maintenance level, which sits this many percentage points higher. Without the
       * gap, any downward tick in price opens a margin call, which is not how a
       * securities-backed line behaves anywhere (Schwab's Pledged Asset Line and
       * Morgan Stanley's Portfolio Loan Account both publish the two levels
       * separately). 50% initial + 15 = 65% maintenance for equity.
       */
      maintenanceBuffer: 15,
      /*
       * Graded cure ladder. A breach is given less time the worse it is. `upto` is the
       * shortfall as a percentage of the facility's maintenance value — see
       * `cureDaysFor` for why severity rather than absolute LTV — and `days` are
       * working days. The widest band carries RBI's requirement that a shortfall caused
       * by price movement is made good within seven working days; past that, a breach
       * deep enough to threaten recovery is given progressively less room.
       * `marginDays` above remains the fallback when no band matches.
       */
      marginBands: [
        { upto: 2, days: 7 },
        { upto: 5, days: 5 },
        { upto: 10, days: 3 },
        { upto: 999, days: 1 },
      ],
      /*
       * Concentration caps, as a percentage of the pool's market value that any one
       * security (or any one issuer) may contribute towards cover. 100 disables the
       * cap, which is the shipped default because the illustrative pools here hold one
       * or two lines each and any real cap would simply shrink every one of them. Set
       * these to a real policy number (25–60 is the usual range) on a diversified book.
       */
      concentrationLimit: 100,
      issuerConcentrationLimit: 100,
      /*
       * Penal spread in percentage points, added to the contract rate for each day a
       * facility is in default. Charged per day, so a facility that is overdue for part
       * of an accrual span is only penalised for that part.
       */
      penalRate: 3,
      // RBI: advances above this may only be secured by SEBI Group 1 shares.
      group1Threshold: 500000,
      // Flat charge raised when a mandate presentation is returned unpaid.
      bounceCharge: 500,
    },
    products: [
      {
        id: "LAS01",
        name: "Credit Line · Regular",
        sap: "23A",
        referenceSap: "20A",
        rate: 12,
      },
      {
        id: "LAS02",
        name: "Credit Line · Tranche-based",
        sap: "23A",
        referenceSap: "20B",
        rate: 12,
      },
      {
        id: "LAS03",
        name: "Term Loan",
        sap: "23A",
        referenceSap: "20C",
        rate: 12,
      },
    ],
    securities: [],
    customers: [],
    proposals: [],
    collateral: [],
    loans: [],
    requests: [],
    // Loan closures (services/closure.mjs), read from SAP's closure table once it exists.
    closures: [],
    receipts: [],
    invoices: [],
    margins: [],
    sales: [],
    // e-NACH mandates per customer, and each debit raised against them.
    mandates: [],
    presentations: [],
    journals: [],
    notifications: [],
    runs: [],
    audit: [],
  };
  return workspace;
}
