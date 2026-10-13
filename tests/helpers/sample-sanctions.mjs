/*
 * Applications & sanctions read model, shaped as the SanctionSet entity the SAP OData
 * service will return (one row per ZFS_LMSDEMO_T004 record, plus the derived limit
 * figures the report adds). MANDT is not a property: OData is always called for one
 * client (`sap-client`), so it never reaches the UI.
 *
 * The OData service is not built yet, so every mode serves the sample records below
 * together with any local application that was raised with a sanction number.
 * `source` tells the screen which of the two it is looking at.
 */
import { valuation } from "../../server/services/valuation.mjs";
import { lasSanctionStatus } from "../../server/integrations/sap/loan-sanction.mjs";

/* One sample row per record. Only the Debt MF rows carry ISIN / issue / face value /
   redemption / security details; equity sanctions leave them blank. */
const SAMPLE = [
  // SanctionNumber, LAN, BusinessPartner, BusinessPartnerDescription, ProductCategory, LoanType, LimitAmount, UtilizedAmount, StartDate, EndDate, Term, InterestPercentage, InterestFrequency, TransactionNumber
  ["SAN-2026-0001", "LAN0000001", "0700001001", "Anil Gupta", "Equity Shares", "Credit Line · Regular", 2000000, 1200000, "2026-04-01", "2027-03-31", 12, 12, "Monthly", "1000000101"], // prettier-ignore
  ["SAN-2026-0002", "LAN0000002", "0700001002", "Meera Shah", "Equity MF", "Credit Line · Tranche-based", 3000000, 1750000, "2026-05-01", "2027-04-30", 12, 11.5, "Monthly", "1000000102"], // prettier-ignore
  ["SAN-2026-0003", "LAN0000003", "0700001003", "Arjun Mehta", "Debt MF", "Term Loan", 3000000, 2650000, "2026-06-01", "2028-05-31", 24, 10.75, "Quarterly", "1000000103"], // prettier-ignore
  ["SAN-2026-0004", "", "0700001001", "Anil Gupta", "Debt MF", "Credit Line · Regular", 1500000, 0, "2026-09-01", "2027-08-31", 12, 10.5, "Monthly", ""], // prettier-ignore
  ["SAN-2026-0005", "", "0700001002", "Meera Shah", "Equity Shares", "Term Loan", 4000000, 0, "2026-09-15", "2029-09-14", 36, 12.5, "Quarterly", ""], // prettier-ignore
].map(
  (
    [
      SanctionNumber,
      LAN,
      BusinessPartner,
      BusinessPartnerDescription,
      ProductCategory,
      LoanType,
      LimitAmount,
      UtilizedAmount,
      StartDate,
      EndDate,
      Term,
      InterestPercentage,
      InterestFrequency,
      TransactionNumber,
    ],
    i,
  ) => {
    const debt = ProductCategory === "Debt MF";
    return {
      CompanyCode: "1000",
      SanctionNumber,
      LAN,
      BusinessPartner,
      BusinessPartnerDescription,
      ProductType: "23A",
      ProductCategory,
      SanctionName: `${BusinessPartnerDescription} · ${LoanType}`,
      StartDate,
      EndDate,
      LimitAmount,
      LimitCurrency: "INR",
      Currency: "INR",
      PenalCharges: 3,
      AdditionalInterest: 0,
      Incremental: i === 1,
      LoanType,
      Term,
      GST: true,
      ISIN: debt ? `DEMO-DEBT-0${i - 1}` : "",
      IssueStart: debt ? StartDate : "",
      IssueEnd: debt ? EndDate : "",
      InterestPercentage,
      FaceValue: debt ? 1000 : null,
      InterestCalculation: "Actual / 365",
      InterestFrequency,
      RedemptionPremium: debt ? 0.5 : null,
      Remarks: "Illustrative sanction record",
      Status: "02",
      SecurityNumber: debt ? `SEC0${i + 4}` : "",
      CreatedBy: "seed",
      CreatedOn: StartDate,
      CreatedAt: "10:00:00",
      ApprovedOn: null,
      ApprovedAt: null,
      TransactionNumber,
      UtilizedAmount,
      AvailableAmount: LimitAmount - UtilizedAmount,
    };
  },
);

/* A local application, approved or awaiting sanction approval, in the same shape. It
   has no SAP deal yet, so it has no transaction number. */
function fromProposal(s, p) {
  const c = s.customers.find((x) => x.id === p.customerId),
    prod = s.products.find((x) => x.id === p.productId),
    utilized = valuation(s, p.id).outstanding;
  return {
    id: p.id,
    CompanyCode: p.companyCode,
    SanctionNumber: p.sanctionNo || "",
    ApplicationId: p.id,
    LAN: p.lan,
    BusinessPartner: p.partner || c?.sapCustomer || p.customerId,
    BusinessPartnerDescription: p.partnerDesc || c?.name || "",
    ProductType: p.productType,
    ProductCategory: p.productCategory,
    SanctionName: p.sanctionName,
    StartDate: p.startDate,
    EndDate: p.endDate,
    LimitAmount: p.sanction,
    LimitCurrency: p.limitCurrency,
    Currency: p.currency,
    PenalCharges: p.penalCharges,
    AdditionalInterest: p.additionalInterest,
    Incremental: p.incremental,
    LoanType: prod?.name || p.productId,
    Term: p.tenure,
    GST: p.gst,
    ISIN: p.isin,
    IssueStart: p.issueStart,
    IssueEnd: p.issueEnd,
    InterestPercentage: p.rate,
    FaceValue: p.faceValue,
    InterestCalculation: p.interestCalc,
    InterestFrequency: p.frequency,
    RedemptionPremium: p.redemptionPremium,
    Remarks: p.notes,
    Status: lasSanctionStatus(p),
    SecurityNumber: p.securityNo,
    CreatedBy: p.createdBy,
    CreatedOn: p.createdAt,
    CreatedAt: p.createdTime || "",
    ApprovedOn: p.approvedOn || null,
    ApprovedAt: p.approvedTime || null,
    TransactionNumber: "",
    UtilizedAmount: utilized,
    AvailableAmount: p.sanction - utilized,
  };
}

/* Newest first, as the report reads T004: created on, created at, sanction number. */
export function readSanctions(s) {
  const records = [
    // Approved, rejected and returned (reversed): pending ones are on the Applications tab.
    ...s.proposals
      .filter((p) => (p.sanctionNo && p.stage >= 31) || p.stage === 99 || p.returned)
      .map((p) => fromProposal(s, p)),
    ...SAMPLE,
  ].sort(
    (a, b) =>
      String(b.CreatedOn || "").localeCompare(String(a.CreatedOn || "")) ||
      String(b.CreatedAt || "").localeCompare(String(a.CreatedAt || "")) ||
      String(b.SanctionNumber || "").localeCompare(String(a.SanctionNumber || "")),
  );
  return { source: "sample", records };
}
