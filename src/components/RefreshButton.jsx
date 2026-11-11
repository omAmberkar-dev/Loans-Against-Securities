/*
 * The one Refresh every list and report has (human, 2026-11-09: "have a good refresh button", on
 * every list / report page): the same button in the same place (the table's toolbar), reading the
 * page's data from SAP again and turning while it does. An icon alone, with no time beside it
 * (human, 2026-11-11).
 *
 *   onRefresh  the page's own re-read (a report that reads SAP itself); without it, the
 *              signed-in workspace is read again (what the lists show, and what the pages that
 *              read SAP separately follow).
 *
 * Outside the signed-in app (a table on its own, in a test) there is nothing to read again: no
 * button.
 */
import React, { useContext, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { WorkspaceContext } from "../context/WorkspaceContext.jsx";

export function RefreshButton({ onRefresh, label = "Refresh" }) {
  const workspace = useContext(WorkspaceContext);
  const run = onRefresh || workspace?.reload;
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  if (!run) return null;
  async function refresh() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      await run();
    } finally {
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="icon-button refresh-button"
      onClick={refresh}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={busy ? "Refreshing" : label}
      data-tip="Read the data from SAP again"
    >
      <RefreshCw size={16} className={busy ? "spin" : undefined} />
    </button>
  );
}
