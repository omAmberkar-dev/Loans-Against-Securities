/*
 * Allocations: the checker's own page (human, 2026-10-12), beside Collections in the
 * sidebar. Since 2026-10-14 it is the SAP prototype's Receipt Allocation screen
 * (collections/ReceiptAllocation.jsx): Selection Criteria, To Be Allocated and Allocated,
 * and the allocation waterfall.
 * The sidebar shows the page to checkers and admins only; a maker who opens
 * #allocations is told so.
 */
import React from "react";
import { Panel } from "../components/Panel.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ReceiptAllocation } from "./collections/ReceiptAllocation.jsx";

export function AllocationsPage() {
  const { checker } = useWorkspace();
  if (!checker)
    return (
      <Panel title="Allocations">
        <p className="panel-note">This page is for checkers. Allocated receipts are listed under Collections → Allocated.</p>
      </Panel>
    );
  // rc-workflow: the receipt screens' page canvas and card styles (collections.css).
  return (
    <div className="rc-workflow">
      <ReceiptAllocation />
    </div>
  );
}
