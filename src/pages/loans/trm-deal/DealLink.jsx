/*
 * A TRM transaction number (a drawdown's deal, a collateral line's security deal) that opens
 * SAP's display of it (DealDialog.jsx; human, 2026-11-02). Without a number it reads `empty`;
 * without a company code there is no deal to read, so it stays text.
 */
import React, { useState } from "react";
import { alphaOut } from "../../../utils/sapNumber.js";
import { DealDialog } from "./DealDialog.jsx";

export function DealLink({ number, companyCode, empty = "—" }) {
  const [open, setOpen] = useState(false);
  const shown = alphaOut(number);
  if (!shown) return <>{empty}</>;
  if (!companyCode) return <>{shown}</>;
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Display SAP transaction ${shown}`}
        onClick={(e) => {
          // A row around it opens something else.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {shown}
      </button>
      {open && <DealDialog target={{ companyCode, deal: String(number).trim() }} onClose={() => setOpen(false)} />}
    </>
  );
}

/*
 * A sanction's Purchase Transaction Nos (human, 2026-11-03): the purchase security deal SAP
 * makes for each collateral line at the checker's Approve (ZFS_LAS_WEB_T003 PurTransaction),
 * one per line, so a sanction may have several. Comma-separated, each opening SAP's display;
 * `empty` when no line has one yet. Never a made-up number.
 */
export const purchaseTransactions = (numbers) => [...new Set((numbers || []).map(alphaOut).filter(Boolean))];
export const purchaseTransactionText = (numbers) => purchaseTransactions(numbers).join(", ");
export function PurchaseTransactions({ numbers, companyCode, empty = "—" }) {
  const list = [...new Map((numbers || []).filter((n) => alphaOut(n)).map((n) => [alphaOut(n), String(n).trim()])).values()];
  if (!list.length) return <>{empty}</>;
  return (
    <span className="purchase-txns">
      {list.map((n, i) => (
        <span key={n}>
          <DealLink number={n} companyCode={companyCode} />
          {i < list.length - 1 && ","}
        </span>
      ))}
    </span>
  );
}
