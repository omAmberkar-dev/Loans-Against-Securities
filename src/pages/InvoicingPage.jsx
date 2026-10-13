/*
 * Invoicing: the checker's own sidebar page (human, 2026-10-13), beside Collections
 * rather than a tab inside it. It holds the read-only Invoice Report
 * (collections/InvoiceReportTab.jsx). The sidebar shows it to checkers and admins only;
 * a maker who opens #invoicing is told so.
 */
import React from "react";
import { Panel } from "../components/Panel.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { InvoiceReportTab } from "./collections/InvoiceReportTab.jsx";

export function InvoicingPage() {
  const { checker } = useWorkspace();
  if (!checker)
    return (
      <Panel title="Invoicing">
        <p className="panel-note">This page is for checkers.</p>
      </Panel>
    );
  // rc-workflow: the receipt screens' page canvas and card styles (collections.css).
  return (
    <div className="rc-workflow">
      <InvoiceReportTab />
    </div>
  );
}
