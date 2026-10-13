/*
 * Allocations: the checker's own page (human, 2026-10-12), beside Collections in the
 * sidebar rather than a tab inside it; all allocation work is here.
 * Two tabs (collections/CheckerAllocationsTab.jsx, named by the user 2026-10-13):
 * Receipts to be Allocated, the approved receipts the checker allocates, and Receipts
 * Allocated, the allocation history.
 * The sidebar shows the page to checkers and admins only; a maker who opens
 * #allocations is told so.
 */
import React, { useState } from "react";
import { Panel } from "../components/Panel.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { AllocationHistoryTab, UnallocatedTab } from "./collections/CheckerAllocationsTab.jsx";

const TABS = [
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
