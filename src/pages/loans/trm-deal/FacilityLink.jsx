/*
 * A Facility No / Sanction No (SAP's facility number) that opens SAP's display of the facility
 * (FacilityDialog.jsx), as a Drawdown No opens its deal (human, 2026-11-02). Without a number
 * it reads `empty`; without a company code there is no facility to read, so it stays text.
 */
import React, { useState } from "react";
import { alphaOut } from "../../../utils/sapNumber.js";
import { FacilityDialog } from "./FacilityDialog.jsx";

export function FacilityLink({ number, companyCode, empty = "—" }) {
  const [open, setOpen] = useState(false);
  const shown = alphaOut(number);
  if (!shown) return <>{empty}</>;
  if (!companyCode) return <>{shown}</>;
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Display SAP facility ${shown}`}
        onClick={(e) => {
          // A row or card around it opens something else.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {shown}
      </button>
      {open && <FacilityDialog target={{ companyCode, facility: String(number).trim() }} onClose={() => setOpen(false)} />}
    </>
  );
}
