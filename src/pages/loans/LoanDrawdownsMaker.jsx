/*
 * Maker view of Loan & Drawdowns: a Drawdown Workbench and a List of Drawdowns. Both
 * stay mounted, so switching tabs keeps each one's filters. Create Drawdown raises a real
 * LAS drawdown request (loanService.js); the register shows it alongside the mock rows.
 */
import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Loader } from "../../components/Loader.jsx";
import { Tabs } from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { DrawdownList } from "./DrawdownList.jsx";
import { DrawdownModal } from "./DrawdownModal.jsx";
import { DrawdownWorkbench } from "./DrawdownWorkbench.jsx";
import { createDrawdown, loadFacilities } from "./loanService.js";
import "./loans.css";

export function LoanDrawdownsMaker() {
  const { data, reload } = useWorkspace();
  const [view, setView] = useState("workbench"),
    [facilities, setFacilities] = useState(null),
    [error, setError] = useState(""),
    [drawdowns, setDrawdowns] = useState([]),
    [target, setTarget] = useState(null),
    [notice, setNotice] = useState("");
  useEffect(() => {
    loadFacilities()
      .then((r) => {
        setFacilities(r.facilities);
        setDrawdowns(r.drawdowns);
      })
      .catch((e) => setError(e.message));
  }, []);
  /*
   * Each facility's figures as the server checks a drawdown against them: Current Amount
   * is what is drawn plus the drawdowns waiting for the checker; Available Amount is LAS's
   * drawing power (already net of those), the figure behind "Cannot exceed the ₹… this
   * sanction may still draw". A facility with no LAS application keeps the feed's figures.
   */
  const rows = useMemo(
    () =>
      (facilities || []).map((f) => {
        if (!f.applicationId) return { ...f, available: f.limit - f.utilised };
        const pending = data.requests
          .filter((r) => r.proposalId === f.applicationId && r.type === "Drawdown" && r.status === "Pending")
          .reduce((a, r) => a + r.amount, 0);
        const utilised = f.utilised + pending;
        const power = data.drawingPower?.[f.applicationId];
        return { ...f, utilised, available: power ?? f.limit - utilised };
      }),
    [facilities, data],
  );

  async function create(facility, form) {
    const record = await createDrawdown(facility, form);
    setDrawdowns((list) => [{ ...record, session: true }, ...list]);
    setTarget(null);
    setNotice(
      `${record.message || `Drawdown request ${record.txnNo} created.`} Facility ${facility.txnNo}: sent to the checker for approval.`,
    );
    await reload();
  }

  return (
    <>
      <Tabs
        items={[
          ["workbench", "Drawdown Workbench"],
          ["list", "List of Drawdowns"],
        ]}
        active={view}
        onSelect={setView}
      />
      {notice && (
        <div className="notice info ld-notice" role="status">
          <CheckCircle2 size={18} />
          <span>{notice}</span>
          <button className="text-button" onClick={() => setNotice("")}>
            Dismiss
          </button>
        </div>
      )}
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : !facilities ? (
        <p className="ld-busy">
          <Loader label="Loading facilities" /> Loading facilities…
        </p>
      ) : (
        <>
          <div hidden={view !== "workbench"}>
            <DrawdownWorkbench rows={rows} onDrawdown={setTarget} />
          </div>
          <div hidden={view !== "list"}>
            <DrawdownList drawdowns={drawdowns} />
          </div>
        </>
      )}
      {target && (
        <DrawdownModal
          facility={rows.find((f) => f.id === target.id) || target}
          onClose={() => setTarget(null)}
          onCreate={create}
        />
      )}
    </>
  );
}
