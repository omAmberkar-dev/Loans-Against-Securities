import { maxLoanAmount } from "../services/loan-application.mjs";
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
  30: "Sanction approval",
  31: "Fee collection",
  40: "KYC checks",
  50: "Agreement",
  60: "Pledge confirmation",
  70: "Ready for disbursement",
  80: "Active",
  90: "Closed",
  99: "Rejected",
};
/* Product category (ZPROD_CAT): the one list behind the sanction's product category
   and the loan application's collateral category, so the two can never disagree. */
export const productCategories = ["Equity Shares", "Equity MF", "Debt MF"];
export function seed() {
  const today = new Date().toISOString().slice(0, 10);
  /*
   * `issuer` groups securities that share credit risk, so a concentration cap can be
   * applied to the exposure rather than to each line separately (three funds from one
   * AMC, or equity plus a bond of the same company, are not diversification).
   *
   * `group` is SEBI's classification. RBI bars NBFCs from accepting anything outside
   * Group 1 as collateral for advances above the Group 1 threshold, and the rule is
   * about listed shares, so it is only enforced for `type === "Equity"`.
   */
  const securities = [
    // id, classId, name, isin, type, price, issuer, group
    ["SEC01", "400000", "HDFC Bank", "INE040A01034", "Equity", 980, "HDFC Bank", "Group 1"], // prettier-ignore
    ["SEC02", "400001", "Reliance Industries", "INE002A01018", "Equity", 1500, "Reliance Industries", "Group 1"], // prettier-ignore
    ["SEC03", "400002", "ICICI Bank", "INE090A01021", "Equity", 1350, "ICICI Bank", "Group 1"], // prettier-ignore
    ["SEC04", "400003", "State Bank of India", "INE062A01020", "Equity", 820, "State Bank of India", "Group 1"], // prettier-ignore
    ["SEC05", "400004", "Bharti Airtel", "INE397D01024", "Equity", 1800, "Bharti Airtel", "Group 1"], // prettier-ignore
    ["SEC06", "MF001", "Sample Liquid Fund", "DEMO-DEBT-01", "Debt MF", 3200, "Sample AMC", "Group 1"], // prettier-ignore
    ["SEC07", "MF002", "Sample Corporate Bond Fund", "DEMO-DEBT-02", "Debt MF", 45, "Sample AMC", "Group 1"], // prettier-ignore
    ["SEC08", "MF003", "Sample Short Duration Fund", "DEMO-DEBT-03", "Debt MF", 68, "Sample AMC", "Group 1"], // prettier-ignore
    ["SEC09", "MF004", "Sample Large Cap Fund", "DEMO-EQUITY-01", "Equity MF", 125, "Sample AMC", "Group 1"], // prettier-ignore
    ["SEC10", "MF005", "Sample Flexi Cap Fund", "DEMO-EQUITY-02", "Equity MF", 180, "Sample AMC", "Group 1"], // prettier-ignore
    ["SEC11", "MF006", "Sample Index Fund", "DEMO-EQUITY-03", "Equity MF", 210, "Sample AMC", "Group 1"], // prettier-ignore
  ].map(([id, classId, name, isin, type, price, issuer, group]) => ({
    id,
    classId,
    name,
    isin,
    type,
    price,
    issuer,
    group,
    priceDate: today,
    eligible: true,
  }));
  const customers = [
    "Anil Gupta",
    "Meera Shah",
    "Arjun Mehta",
    "Kavya Rao",
    "Meridian Industries Pvt Ltd",
  ].map((name, i) => ({
    id: `C000${i + 1}`,
    name,
    type: i === 4 ? "Corporate" : "Individual",
    pan: `DEMO${i + 1}`,
    email: `customer${i + 1}@example.com`,
    phone: "9000000000",
    address: [
      "Mumbai, Maharashtra",
      "Pune, Maharashtra",
      "Bengaluru, Karnataka",
    ][i % 3],
    gst: "",
    tan: "",
    lei: "",
    dematBank: "HDFC Bank",
    dpId: "DEMO-DP",
    dematId: `DEMO000${i + 1}`,
    status: i < 3 ? "Ops approved" : "Draft",
    createdBy: "seed",
    createdAt: today,
    documents: [],
    dedupe: i < 3 ? "Clear" : "Pending",
    customerCode: i < 3 ? `LASC-${String(i + 1).padStart(6, "0")}` : "",
    sapCustomer: i < 3 ? `SIM-C-100${i + 1}` : "",
    verifiedBy: i < 3 ? "seed-checker" : "",
    opsApprovedBy: i < 3 ? "seed-operations" : "",
    city: ["Mumbai", "Bengaluru", "Ahmedabad", "Pune", "Surat"][i % 5],
    state: ["Maharashtra", "Karnataka", "Gujarat", "Maharashtra", "Gujarat"][
      i % 5
    ],
    pincode: ["400001", "560001", "380001", "411001", "395003"][i % 5],
  }));
  const proposals = [
    ["P2026-001", "C0001", "LAS01", 2000000, 80],
    ["P2026-002", "C0002", "LAS02", 3000000, 80],
    // Deliberately over-drawn against its cover so the demo opens with a live
    // maintenance breach: 26.5 L outstanding against a 39.6 L pool is a 66.9% LTV,
    // past the 65% maintenance level. The 76 K shortfall is 2.95% of that level, so
    // the call lands in the five-working-day band.
    ["P2026-003", "C0003", "LAS03", 3000000, 80],
    ["P2026-004", "C0004", "LAS01", 1500000, 20],
    ["P2026-005", "C0005", "LAS02", 4000000, 30],
    ["P2026-006", "C0001", "LAS01", 1000000, 10],
  ].map(([id, customerId, productId, requested, stage]) => ({
    id,
    customerId,
    productId,
    requested,
    sanction: requested,
    stage,
    rate: 12,
    tenure: 12,
    frequency: "Monthly",
    repayment: "Bullet",
    createdAt: today,
    createdBy: "seed",
    feePaid: stage >= 40,
    agreement: stage >= 60,
    notes: "Illustrative local demonstration",
    approvedBy: stage === 80 ? "seed-checker" : null,
  }));
  const collateral = [
    ["COL001", "P2026-001", "SEC02", 2000],
    ["COL002", "P2026-001", "SEC04", 3000],
    ["COL003", "P2026-002", "SEC06", 1200],
    ["COL004", "P2026-003", "SEC05", 2200],
    ["COL005", "P2026-004", "SEC01", 4000],
    ["COL006", "P2026-005", "SEC03", 7000],
    ["COL007", "P2026-006", "SEC09", 20000],
  ].map(([id, proposalId, securityId, quantity], i) => ({
    id,
    proposalId,
    securityId,
    quantity,
    status: i < 4 ? "Pledged" : "Pending",
    // Confirmed pledges have cleared the whole depository flow; the rest are seeded
    // part-way through it so the lifecycle is visible without having to create one.
    pledgeStage: i < 4 ? PLEDGE_FINAL : i - 3,
    depository: "NSDL",
    reference: `SIM-PLEDGE-${i + 1}`,
    expiry: "2027-09-30",
    createdBy: "seed",
  }));
  const loans = [
    ["L2026-001", "P2026-001", 1800000],
    ["L2026-002", "P2026-002", 2400000],
    ["L2026-003", "P2026-003", 2650000],
  ].map(([id, proposalId, principal]) => ({
    id,
    proposalId,
    principal,
    original: principal,
    interest: 0,
    accrued: 0,
    createdAt: today,
    disbursedAt: today,
    lastAccrued: today,
    status: "Active",
    dpd: 0,
    maturity: "2027-09-22",
  }));
  const workspace = {
    version: 1,
    // Matches POLICY_VERSION in services/policy.mjs; see `migrate` there.
    policyVersion: 3,
    /* Seeded past the three codes the seed itself allocates, so the first customer
       created in the UI does not collide with a seeded one. */
    counters: { customerCode: 3 },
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
      lenderDemat: "DEMO-LENDER",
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
    securities,
    customers,
    proposals,
    collateral,
    loans,
    customerRequests: [],
    requests: [],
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
    audit: [
      {
        id: "AUD-SEED",
        at: new Date().toISOString(),
        actor: "system",
        action: "Workspace initialized",
        entity: "LAS Central",
        detail: "Illustrative data; no live external transactions.",
      },
    ],
  };
  /* Each seeded application declares as its collateral the holdings later pledged
     against it (one asset class each), at the policy LTV for that class, so the sample
     obeys the same max-loan rule as a typed application. */
  const CLASS = {
    Equity: "Equity Shares",
    "Equity MF": "Equity MF",
    "Debt MF": "Debt MF",
  };
  const LTV = {
    "Equity Shares": workspace.settings.equityLtv,
    "Equity MF": workspace.settings.equityMfLtv,
    "Debt MF": workspace.settings.debtLtv,
  };
  const sec = (c) => securities.find((x) => x.id === c.securityId);
  for (const p of proposals) {
    const lines = collateral.filter((c) => c.proposalId === p.id);
    p.proposalDate = today;
    // The term runs from today for the seeded tenure, ending the day before.
    const end = new Date(today);
    end.setUTCMonth(end.getUTCMonth() + p.tenure);
    end.setUTCDate(end.getUTCDate() - 1);
    p.startDate = today;
    p.endDate = end.toISOString().slice(0, 10);
    p.collateralType = CLASS[sec(lines[0]).type];
    p.collateralCategory = p.collateralType;
    p.collateralLines = lines.map((c) => {
      const type = CLASS[sec(c).type],
        value = c.quantity * sec(c).price;
      return {
        collateralType: type,
        securityId: c.securityId,
        name: sec(c).name,
        isin: sec(c).isin,
        quantity: c.quantity,
        price: sec(c).price,
        value,
        ltvPercent: LTV[type],
        maxLoanAmount: maxLoanAmount(value, LTV[type]),
      };
    });
    p.collateralValue = p.collateralLines.reduce((t, l) => t + l.value, 0);
    p.ltvPercent = LTV[p.collateralType];
    p.maxLoanAmount =
      Math.round(
        p.collateralLines.reduce((t, l) => t + l.maxLoanAmount, 0) * 100,
      ) / 100;
  }
  return workspace;
}
