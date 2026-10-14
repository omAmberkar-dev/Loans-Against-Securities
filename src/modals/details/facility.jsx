/* A Drawdown Workbench facility that has no LAS application (modal.facility, the
   workbench row): what SAP's sanction row says about it, read-only, and why LAS can
   neither open an application for it nor raise a drawdown on it. A facility WITH an
   application opens that application (the proposal detail) instead. */
import React from "react";
import { fmtAmount } from "../../pages/loans/loanRules.js";
import { date } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";

/* The reason, as the workbench row's note and this dialog give it. */
export const NO_APPLICATION = "No LAS application";
export const noApplicationReason = (f) =>
  `Facility ${f.facilityNo || f.id} is in SAP's sanction list (company code ${f.coCode || "—"}), but this LAS workspace holds no loan application for it. ` +
  "A drawdown is raised on a LAS application, which LAS checks against that application's sanction, collateral and drawing power, so none can be requested here. " +
  "This happens when the sanction was created outside this LAS (directly in SAP, or in another LAS database), or when the LAS workspace was reset after it was approved.";

export function facilityDetail(workspace) {
  const f = workspace.modal.facility;
  return {
    title: `Facility ${f.facilityNo || f.id}`,
    sub: NO_APPLICATION,
    body: (
      <>
        <div className="notice info" role="note">
          <span>{noApplicationReason(f)}</span>
        </div>
        {details(
          [
            ["Company code", f.coCode && <CompanyCode code={f.coCode} />],
            ["Facility No", f.facilityNo],
            ["Description", f.facilityDesc],
            ["Business partner", [f.bp, f.bpName].filter(Boolean).join(" – ")],
            ["Start date", f.startDate && date(f.startDate)],
            ["End date", f.endDate && date(f.endDate)],
            ["Limit", fmtAmount(f.limit, f.currency || "INR")],
          ],
          "Facility in SAP",
        )}
      </>
    ),
    actions: null,
  };
}
