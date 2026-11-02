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
