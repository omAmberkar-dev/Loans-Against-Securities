/*
 * useFresh: a checker screen that reads the workspace afresh when it opens, so receipts
 * approved or allocated since the page loaded show. Used by the Allocations page
 * (ReceiptAllocation.jsx) and the Invoice Report (InvoiceReportTab.jsx).
 */
import React, { useEffect, useState } from "react";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import "./collections.css";

/* `gate` is the loading or error panel, or null once read. */
export function useFresh(title, what = "allocations") {
  const { reload } = useWorkspace();
  const [load, setLoad] = useState({ loading: true });
  function refresh() {
    setLoad({ loading: true });
    reload().then((fresh) => setLoad(fresh ? {} : { error: `The ${what} could not be loaded.` }));
  }
  useEffect(refresh, []);
  const gate = load.loading ? (
    <Panel className="rc-card" title={title}>
      <small className="rc-busy">
        <Loader label={"Loading " + what} /> Loading {what}…
      </small>
    </Panel>
  ) : load.error ? (
    <Panel className="rc-card" title={title}>
      <p className="rc-err rc-load-error" role="alert">
        {load.error}{" "}
        <button type="button" className="text-button" onClick={refresh}>
          Retry
        </button>
      </p>
    </Panel>
  ) : null;
  const refreshButton = (
    <Button type="button" secondary onClick={refresh}>
      Refresh
    </Button>
  );
  return { gate, refreshButton };
}
