/*
 * Prepayment: the SAP prototype "Updation of prepayment" (human, 2026-10-15), beside
 * Collections in the sidebar. A maker raises prepayments here (collections/Prepayment.jsx);
 * a checker gets the Prepayment Approval workbench instead (collections/
 * PrepaymentApproval.jsx, human 2026-10-15: the checker's screen is Prepayment). An admin,
 * holding both roles, gets the maker's screen and the workbench under Prepayment Approval.
 */
import React from "react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { Prepayment } from "./collections/Prepayment.jsx";
import { PrepaymentApproval } from "./collections/PrepaymentApproval.jsx";

export function PrepaymentPage() {
  const { checker, maker } = useWorkspace();
  // The app's own page canvas and cards (human, 2026-11-30: "match the application"), not the receipt screens' rc-workflow.
  return checker && !maker ? <PrepaymentApproval /> : <Prepayment />;
}
