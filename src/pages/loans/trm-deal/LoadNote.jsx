/* A failed SAP read, said quietly (human, 2026-11-19): one muted line with a retry, and the
   technical message in a tooltip, not an alarm box over the record. */
import React from "react";
import { Info, RefreshCw } from "lucide-react";

export function LoadNote({ message, onRetry }) {
  return (
    <p className="td-load-note" role="status">
      <span className="td-load-note-text" data-tip={message} tabIndex={0}>
        <Info size={14} aria-hidden="true" />
        Couldn't load from SAP
      </span>
      <button type="button" className="icon-button" aria-label="Retry" data-tip="Retry" onClick={onRetry}>
        <RefreshCw size={14} aria-hidden="true" />
      </button>
    </p>
  );
}
