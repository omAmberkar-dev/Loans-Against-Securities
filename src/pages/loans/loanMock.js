/*
 * Mock layer for Loan & Drawdowns (Maker). EVERYTHING here is placeholder data, kept in
 * this one file so loanService.js can swap it for the real API without touching the UI.
 */

/* Mirrors INTEREST_CATEGORIES in server/services/commands/loans.mjs. */
export const INTEREST_CATEGORIES = ["Fixed", "Variable"];
/* The interest frequencies a drawdown offers (human, 2026-10-07); mirrors
   DRAWDOWN_FREQUENCIES in server/services/commands/loans.mjs. Display text is the value:
   no SAP drawdown service exists yet to map them to codes. */
export const FREQUENCIES = ["Monthly", "Quarterly", "Annually", "Semi-Annually", "At End of Term"];

/* A facility whose SAP row carries no utilisation (a non-LAS row) is shown as unused. */
export const DUMMY_UTILISED = 0; // <== DUMMY – replace with API later

/* A few register rows, linked to the first real facilities loaded. */
// <== DUMMY – replace with API later
export function dummyDrawdowns(facilities) {
  const rows = [
    ["DD0000001001", "23A", "Fixed", 500000, "2026-05-10", "2026-11-10", 11.5],
    ["DD0000001002", "26B", "Variable", 1250000, "2026-07-01", "2027-01-01", 10.75],
    ["DD0000001003", "24A", "Fixed", 750000, "2026-08-18", "2027-02-18", 12],
  ];
  return rows.flatMap(([txnNo, productType, rate, amount, start, end], i) => {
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
      },
    ];
  });
}

let counter = 1003;
/* A dummy Drawdown Txn No; the real number comes from SAP. */
// <== DUMMY – replace with API later
export const nextDrawdownTxnNo = () => "DD" + String(++counter).padStart(10, "0");
