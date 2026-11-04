/*
 * The popup a hotspot on the Invoicing screen opens (human, 2026-10-15): the basic details
 * of the row's sanction (Sanction No) or of its drawdown (Disbursement No, the TRM deal),
 * from the sanctions and drawdowns LAS reads from SAP (invoiceRefs.js), and what the
 * report holds for it. Read-only: no actions.
 */
import React from "react";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { details } from "../../modals/details/detailsGrid.jsx";
import { date, money } from "../../utils/format.js";
import { disbursementInfo, sanctionInfo, stageText } from "./invoiceRefs.js";
import { applicationId } from "../../utils/display.js";

const join = (...parts) => parts.filter(Boolean).join(" – ");
const pct = (v) => (v === null || v === undefined || v === "" ? "" : `${v}%`);

/* What the report holds for the sanction or deal. */
const inReport = (s) =>
  details(
    [
      ["Flows in this report", String(s.flows)],
      ["Amount", money(s.amount)],
      ["To be invoiced", s.toBeInvoiced ? `${s.toBeInvoiced} · ${money(s.toBeInvoicedAmount)}` : "None"],
      ["Invoiced", String(s.invoiced)],
      ["Next due to invoice", s.nextDue && date(s.nextDue)],
    ],
    "In this report",
  );

function sanctionBody(i) {
  const p = i.proposal;
  return (
    <>
      {!p && (
        <div className="notice info" role="note">
          <span>LAS holds no sanction with Sanction No {i.sanctionNo} in company code {i.companyCode}: only what the report row carries is shown.</span>
        </div>
      )}
      {details(
        [
          ["Sanction No", i.sanctionNo],
          ["Company code", <CompanyCode key="cc" code={i.companyCode} />],
          ["Customer", join(i.customer, i.customerName)],
          ["Status", p && stageText(p)],
          ["Approved on", p?.approvedOn && date(p.approvedOn)],
          ["LAS application", p && applicationId(p.id)],
          ["Loan type", p?.loanType],
          ["Sanctioned amount", p && money(p.sanction)],
          ["Currency", p?.currency],
          ["Start date", p?.startDate && date(p.startDate)],
          ["End date", p?.endDate && date(p.endDate)],
          ["Tenure", p?.tenure ? `${p.tenure} months` : ""],
          ["Penal interest", pct(p?.penalCharges)],
        ],
        "Sanction",
      )}
      {p &&
        details(
          [
            ["Collateral value", p.collateralValue != null && money(p.collateralValue)],
            ["LTV", pct(p.ltvPercent)],
            ["Maximum loan amount", p.maxLoanAmount != null && money(p.maxLoanAmount)],
          ],
          "Collateral",
        )}
      {p &&
        details(
          [
            ["Drawdowns", String(i.drawdowns)],
            ["Approved", String(i.approvedDrawdowns)],
            ["Drawn", money(i.drawn)],
            ["Disbursement Nos", i.deals.join(", ")],
          ],
          "Drawdowns",
        )}
      {inReport(i.report)}
    </>
  );
}

function disbursementBody(i) {
  const r = i.request;
  const t = r?.terms || {};
  return (
    <>
      {!r && (
        <div className="notice info" role="note">
          <span>LAS holds no drawdown for Disbursement No {i.deal} in company code {i.companyCode}: only what the report row carries is shown.</span>
        </div>
      )}
      {details(
        [
          ["Disbursement No", i.deal],
          ["Drawdown Request No", i.drawdownNo],
          ["Company code", <CompanyCode key="cc" code={i.companyCode} />],
          ["Customer", join(i.customer, i.customerName)],
          ["Sanction No", i.sanctionNo],
          ["Status", r?.status],
          ["Drawdown amount", r && money(r.amount)],
          ["Currency", i.currency],
          ["Product type", join(i.productType, i.productName)],
          ["Start date", t.startDate && date(t.startDate)],
          ["End date", t.endDate && date(t.endDate)],
          ["Requested on", r?.createdAt && date(r.createdAt)],
        ],
        "Drawdown",
      )}
      {r &&
        details(
          [
            ["Interest category", t.interestCategory],
            ["Interest rate", pct(t.rate)],
            ["Interest frequency", t.frequency],
            ["Interest calculation", t.interestCalc],
            ["Month end", t.monthEnd],
          ],
          "Interest",
        )}
      {inReport(i.report)}
    </>
  );
}

/* `open` is { kind: "sanction" | "disbursement", row }; `rows` the report's rows. */
export function InvoiceRefModal({ open, rows, onClose }) {
  const { data } = useWorkspace();
  const sanction = open.kind === "sanction";
  const info = sanction ? sanctionInfo(data, open.row, rows) : disbursementInfo(data, open.row, rows);
  return (
    <Modal
      wide="preview"
      title={sanction ? `Sanction ${info.sanctionNo}` : `Disbursement ${info.deal}`}
      subtitle={join(info.customer, info.customerName)}
      onClose={onClose}
    >
      <div className="modal-body">{sanction ? sanctionBody(info) : disbursementBody(info)}</div>
      <footer className="modal-foot">
        <Button type="button" secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}
