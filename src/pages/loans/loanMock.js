/*
 * Mock layer for Loan & Drawdowns (Maker). EVERYTHING here is placeholder data, kept in
 * this one file so loanService.js can swap it for the real API without touching the UI.
 */

// <== DUMMY – replace with API later
export const PRODUCT_TYPES = [
  { value: "23A", label: "23A", description: "Credit Line - Regular" },
  { value: "23B", label: "23B", description: "Credit Line - Tranche based" },
  { value: "24A", label: "24A", description: "Term Loan" },
  { value: "26B", label: "26B", description: "Loan against Securities" },
];
// <== DUMMY – replace with API later
export const INTEREST_CATEGORIES = ["Fixed", "Variable"];
// <== DUMMY – replace with API later
export const CALC_METHODS = [
  { value: "1", label: "1 - 30/360" },
  { value: "2", label: "2 - act/360" },
  { value: "3", label: "3 - act/365" },
];
// <== DUMMY – replace with API later
export const FREQUENCIES = ["Monthly", "Quarterly", "Half-yearly", "Yearly", "At maturity"];
// <== DUMMY – replace with API later
export const REPAYMENT_METHODS = [
  { value: "1", label: "1 Final Repayment" },
  { value: "2", label: "2 Equal Instalments" },
  { value: "3", label: "3 Bullet with periodic interest" },
];
// <== DUMMY – replace with API later
export const CURRENCIES = ["INR", "USD"];

/* A facility whose SAP row carries no utilisation (a non-LAS row) is shown as unused. */
export const DUMMY_UTILISED = 0; // <== DUMMY – replace with API later

/* A few register rows, linked to the first real facilities loaded. */
// <== DUMMY – replace with API later
export function dummyDrawdowns(facilities) {
  const rows = [
    ["DD0000001001", "23A", "Fixed", 500000, "2026-05-10", "2026-11-10", 11.5, "REF-0001"],
    ["DD0000001002", "26B", "Variable", 1250000, "2026-07-01", "2027-01-01", 10.75, "REF-0002"],
    ["DD0000001003", "24A", "Fixed", 750000, "2026-08-18", "2027-02-18", 12, "REF-0003"],
  ];
  return rows.flatMap(([txnNo, productType, rate, amount, start, end, , ref], i) => {
    const f = facilities[i % Math.max(facilities.length, 1)];
    if (!f) return [];
    return [
      {
        txnNo,
        facilityId: f.id,
        facilityNo: f.txnNo,
        bp: f.bp,
        bpName: f.bpName,
        productType,
        startDate: start,
        endDate: end,
        amount,
        currency: f.currency,
        interestCategory: rate,
        reference: ref,
      },
    ];
  });
}

let counter = 1003;
/* A dummy Drawdown Txn No; the real number comes from SAP. */
// <== DUMMY – replace with API later
export const nextDrawdownTxnNo = () => "DD" + String(++counter).padStart(10, "0");
