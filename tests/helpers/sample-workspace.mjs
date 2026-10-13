/*
 * The sample workspace the automated tests run on: securities with prices, customers,
 * applications at every stage, pledges and loans. It lives here, not in the app: LAS
 * itself starts empty and takes its data from SAP (server/db/seed.mjs, human 2026-10-13).
 * Every other export of seed.mjs (stages, pledge stages, product categories) is passed
 * through, so a test imports everything it needs from this one module.
 */
import { maxLoanAmount } from "../../server/services/loan-application.mjs";
import { PLEDGE_FINAL, seed as emptyWorkspace } from "../../server/db/seed.mjs";
export * from "../../server/db/seed.mjs";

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
    sapCustomer: i < 3 ? `070000100${i + 1}` : "",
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
    reference: `PLEDGE-${i + 1}`,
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
  const workspace = emptyWorkspace();
  workspace.settings.lenderDemat = "DEMO-LENDER";
  Object.assign(workspace, {
    // Past the three codes the sample allocates, so a customer created in a test does not collide.
    counters: { customerCode: 3 },
    securities,
    customers,
    proposals,
    collateral,
    loans,
    audit: [
      {
        id: "AUD-SEED",
        at: new Date().toISOString(),
        actor: "system",
        action: "Workspace initialized",
        entity: "LAS Central",
        detail: "Test sample data.",
      },
    ],
  });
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

/* A data directory for a real server under test, holding the sample workspace (the app
   itself would start empty). The schema is connection.mjs's. */
export async function withSampleData(dir) {
  const { DatabaseSync } = await import("node:sqlite");
  const path = await import("node:path");
  const db = new DatabaseSync(path.join(dir, "las.sqlite"));
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);",
  );
  db.prepare("INSERT OR REPLACE INTO workspace VALUES(1,?)").run(JSON.stringify(seed()));
  db.close();
  return dir;
}

/* What SAP answers the checker's sanction Approve with, as prepareCommand passes it to
   proposalAdvance: the facility it created (its number is the Sanction No). LAS approves
   nothing without one. */
export const SAP_APPROVAL = Object.freeze({ facility: { number: "100999", companyCode: "1000", messages: [] }, securityDeals: [] });
