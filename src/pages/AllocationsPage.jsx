/*
 * Allocations: the checker's own page (human, 2026-10-12), beside Collections in the
 * sidebar rather than a tab inside it; all allocation work is here.
 * Three tabs (collections/CheckerAllocationsTab.jsx): Allocate Dues, where the page lands
 * (human, 2026-10-14): the filters, and the dues SAP's T008 holds for them, allocated
 * flow by flow; Receipts to be Allocated, the approved receipts with an amount left; and
 * Receipts Allocated, the allocation history.
 * The sidebar shows the page to checkers and admins only; a maker who opens
 * #allocations is told so.
 */
import React, { useState } from "react";
import { Panel } from "../components/Panel.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { AllocateDuesTab, AllocationHistoryTab, UnallocatedTab } from "./collections/CheckerAllocationsTab.jsx";

const TABS = [
  ["dues", "Allocate Dues", AllocateDuesTab],
  ["unallocated", "Receipts to be Allocated", UnallocatedTab],
  ["history", "Receipts Allocated", AllocationHistoryTab],
];

export function AllocationsPage() {
  const { checker } = useWorkspace();
  const [active, setActive] = useState(TABS[0][0]);
  if (!checker)
    return (
      <Panel title="Allocations">
        <p className="panel-note">This page is for checkers. Allocated receipts are listed under Collections → Allocated.</p>
      </Panel>
    );
  const Body = TABS.find(([id]) => id === active)[2];
  // rc-workflow: the receipt screens' page canvas, tab strip and card styles (collections.css).
  return (
    <div className="rc-workflow">
      <Tabs items={TABS.map(([id, title]) => [id, title])} active={active} onSelect={setActive} />
      <Body />
    </div>
  );
}
