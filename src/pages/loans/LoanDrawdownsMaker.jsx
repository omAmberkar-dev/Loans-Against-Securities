/*
 * Maker view of Loan & Drawdowns: a Drawdown Workbench and a List of Drawdowns. Both
 * stay mounted, so switching tabs keeps each one's filters. Create Drawdown raises a real
 * LAS drawdown request (loanService.js). The List of Drawdowns is GET /api/sap/drawdowns,
 * re-read whenever the workspace changes (so a new drawdown shows with SAP's number), and
 * each Drawdown Request ID opens that drawdown's detail.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Loader } from "../../components/Loader.jsx";
import { Tabs, inStatusTab } from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { useApiDrawdowns } from "./CheckerApprovalQueue.jsx";
import { DrawdownList } from "./DrawdownList.jsx";
import { DrawdownModal } from "./DrawdownModal.jsx";
import { DrawdownWorkbench } from "./DrawdownWorkbench.jsx";
import { statusOf } from "./loanRules.js";
import { createDrawdown, drawdownRows, loadFacilities, resubmitDrawdown } from "./loanService.js";
import { drawdownBlock, productByKey } from "../../utils/productTypes.js";
import "./loans.css";

export function LoanDrawdownsMaker() {
  const { data, reload, setModal, setNotice } = useWorkspace();
  const [view, setView] = useState("workbench"),
    [facilities, setFacilities] = useState(null),
    [error, setError] = useState(""),
    [target, setTarget] = useState(null),
    // Bumped by a resubmit: the List opens again on Pending, where the drawdown now is.
    [resubmits, setResubmits] = useState(0);
  const drawdowns = useApiDrawdowns(data, true);
  useEffect(() => {
    let current = true;
    loadFacilities(data)
      .then((r) => { if (current) { setFacilities(r.facilities); setError(""); } })
      .catch((e) => current && setError(e.message));
    return () => { current = false; };
  }, [data]);
  /*
   * Each facility's figures as the server checks a drawdown against them: Utilised Amount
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

  async function create(facility, form, request) {
    const record = request ? await resubmitDrawdown(request, form) : await createDrawdown(facility, form);
    setTarget(null);
    if (request) setResubmits((n) => n + 1);
    /* The shared success notice, only once SAP has saved the request: the server's message
       names SAP's Drawdown Request No. as SAP gave it (command.controller.mjs). */
    // The outcome and the number only (human, 2026-10-29); without an SAP row, LAS's request id.
    setNotice(record.message || `Successfully ${request ? "resubmitted" : "created"} — LAS request ${record.requestId}`);
    await reload();
  }

  // The drawdown's own detail (DrawdownApproval.jsx through the request modal), from its API
  // record: a view only, except that a reversed drawdown offers Edit & Resubmit there (onEdit),
  // as an application does on the Sanction screen (human, 2026-10-27).
  const openDrawdown = (r) =>
    setModal({
      type: "request",
      id: r.requestId || r.id,
      drawdown: r.record,
      ...(inStatusTab("reversed", r.status) && r.requestId
        ? {
            onEdit: () => {
              setModal(null);
              editReturned(r.record);
            },
          }
        : { view: true }),
    });
  // A facility's LAS application; with none, why not (modals/details/facility.jsx).
  const openFacility = (f) =>
    setModal(
      f.applicationId && data.proposals.some((p) => p.id === f.applicationId)
        ? { type: "proposal", id: f.applicationId, view: true }
        : { type: "facility", facility: f, view: true },
    );
  // "+ Drawdown" on a facility with no LAS application says why at once, rather than
  // after the form is filled in (createDrawdown would refuse it).
  /* A Term Loan takes one drawdown (human, 2026-11-13): "+ Drawdown" on a sanction that has its
     drawdown says so at once (the server refuses it too). A rejected drawdown does not count. */
  const termLoanBlock = (f) => {
    const earlier = (data.requests || []).filter((r) => r.type === "Drawdown" && r.proposalId === f.applicationId && r.status !== "Rejected");
    const first = productByKey(earlier.find((r) => r.terms?.drawdownProduct)?.terms?.drawdownProduct);
    return earlier.length ? drawdownBlock(first, earlier.length) : "";
  };
  const startDrawdown = (f) => {
    if (!f.applicationId) return openFacility(f);
    const blocked = termLoanBlock(f);
    if (blocked) return setModal({ type: "result", tone: "error", title: "No further drawdown", lines: [blocked] });
    setTarget({ facility: f });
  };
  function editReturned(request) {
    const facility = facilities?.find((f) => f.applicationId === request.proposalId);
    if (!facility) {
      setError("This returned drawdown's facility is not available for editing.");
      return;
    }
    setTarget({ facility, request });
  }

  /* The tabs' attention counts, from the data each tab already shows (no extra request) and
     refreshed with it: facilities expiring soon (draw or renew before the end date), and
     drawdowns the checker returned for correction, which wait on the maker's Edit & Resubmit. */
  const expiring = rows.filter((f) => statusOf(f.endDate) === "EXPIRING SOON").length;
  // The same rows the List's Edit & Resubmit button appears on (DrawdownList.jsx).
  const returned = drawdownRows(drawdowns.records).filter((r) => inStatusTab("reversed", r.status) && r.requestId).length;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  return (
    <>
      <Tabs
        items={[
          ["workbench", "Drawdown Workbench", { count: expiring, label: `${plural(expiring, "facility is", "facilities are")} expiring soon` }],
          ["list", "List of Drawdowns", { count: returned, label: `${plural(returned, "drawdown was", "drawdowns were")} returned to you for correction` }],
        ]}
        active={view}
        onSelect={setView}
      />
      <div hidden={view !== "workbench"}>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !facilities ? (
          <p className="ld-busy">
            <Loader label="Loading facilities" /> Loading facilities…
          </p>
        ) : (
          <DrawdownWorkbench rows={rows} onDrawdown={startDrawdown} onFacility={openFacility} />
        )}
      </div>
      <div hidden={view !== "list"}>
        <DrawdownList
          key={resubmits}
          drawdowns={drawdownRows(drawdowns.records)}
          loading={drawdowns.loading}
          error={drawdowns.error}
          onOpen={openDrawdown}
          active={view === "list"}
        />
      </div>
      {target && (
        <DrawdownModal
          facility={rows.find((f) => f.id === target.facility.id) || target.facility}
          request={target.request}
          onClose={() => setTarget(null)}
          onCreate={create}
        />
      )}
    </>
  );
}
