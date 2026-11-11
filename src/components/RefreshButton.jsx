/*
 * The one Refresh every list and report has (human, 2026-11-09: "have a good refresh button", on
 * every list / report page): the same button in the same place (the table's toolbar), reading the
 * page's data from SAP again, turning while it does, and saying when the data was last read.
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

const clock = (d) => d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function RefreshButton({ onRefresh, label = "Refresh" }) {
  const workspace = useContext(WorkspaceContext);
  const run = onRefresh || workspace?.reload;
  const [busy, setBusy] = useState(false);
  const [readAt, setReadAt] = useState(() => new Date());
  const going = useRef(false);
  if (!run) return null;
  async function refresh() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      await run();
      setReadAt(new Date());
    } finally {
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="button secondary small refresh-button"
      onClick={refresh}
      disabled={busy}
      aria-busy={busy || undefined}
      data-tip={`Read the data from SAP again (last read ${clock(readAt)})`}
    >
      <RefreshCw size={14} className={busy ? "spin" : undefined} />
      {busy ? "Refreshing…" : label}
      <small className="refresh-read">{clock(readAt)}</small>
    </button>
  );
}
