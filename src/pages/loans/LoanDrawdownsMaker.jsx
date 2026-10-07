/*
 * Maker view of Loan & Drawdowns: a Drawdown Workbench and a List of Drawdowns. Both
 * stay mounted, so switching tabs keeps each one's filters. Drawdowns created here live
 * in this component's state only (mock); nothing is written back to the Sanctions data.
 */
import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Tabs } from "../../components/Tabs.jsx";
import { DrawdownList } from "./DrawdownList.jsx";
import { DrawdownModal } from "./DrawdownModal.jsx";
import { DrawdownWorkbench } from "./DrawdownWorkbench.jsx";
import { createDrawdown, loadFacilities } from "./loanService.js";
import "./loans.css";

export function LoanDrawdownsMaker() {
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
  /* The workbench's utilised amount: the facility's own, plus drawdowns made this session. */
  const rows = useMemo(() => {
    const added = {};
    for (const d of drawdowns.filter((d) => d.session))
      added[d.facilityId] = (added[d.facilityId] || 0) + d.amount;
    return (facilities || []).map((f) => ({ ...f, utilised: f.utilised + (added[f.id] || 0) }));
  }, [facilities, drawdowns]);

  async function create(facility, form) {
    const record = await createDrawdown(facility, form);
    setDrawdowns((list) => [{ ...record, session: true }, ...list]);
    setTarget(null);
    setNotice(`Drawdown ${record.txnNo} created for facility ${facility.txnNo}.`);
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
        <p>Loading facilities…</p>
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
