import React from "react";
import { CheckCircle2, AlertTriangle } from "lucide-react";
export function WorkbookCoverage() {
  return (
    <div className="coverage">
      {[
        [
          "LAS Process",
          "Customer onboarding, document storage, local dedupe, collateral lifecycle, receipt allocation, invoicing, waivers, refunds and closure.",
        ],
        [
          "Discussion Notes",
          "Regular credit lines and separate tranche loans, FIFO / proportional allocation, sanction letter downloads and margin notice drafts.",
        ],
        [
          "Customizing",
          "23A loan mapping, 23B mutual funds, 23C equity; class IDs 400000–400004; condition 1230 and flow 1106.",
        ],
        [
          "Links",
          "Reviewed SwiffyLabs, Tata Capital, Bajaj Finserv and Upstox references. Workbook rules are the initial implementation baseline.",
        ],
        [
          "Sheet4",
          "Three loan products, proposal stages 10–70, margin cure and sale workflow, loan servicing, securities master and reports.",
        ],
        [
          "Work flow",
          "Embedded diagram reviewed: customer approval, sanction and drawdown approval, invoice, receipt and principal prepayment.",
        ],
        [
          "Process",
          "Embedded diagram reviewed: customer and securities master, sanction, drawdown, collections, daily limits, DPD and accrual.",
        ],
      ].map(([a, b]) => (
        <div key={a}>
          <CheckCircle2 size={19} />
          <span>
            <b>{a}</b>
            <p>{b}</p>
          </span>
        </div>
      ))}
      <div className="notice amber">
        <AlertTriangle size={18} />
        <span>
          Open policy decisions: debt-MF LTV (85% vs 90%); 20A/B/C vs 23A/B/C
          SAP mappings; invalid source date ranges; borrower/tranche
          cardinality; regulatory DPD bands. Term loans use monthly
          equal-principal installments or bullet repayment; interest invoices
          are consolidated on the EOD billing run. Regulatory DPD bands require
          approval; DPD is shown numerically.
        </span>
      </div>
    </div>
  );
}
