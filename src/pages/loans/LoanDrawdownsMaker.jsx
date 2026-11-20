/*
 * Maker view of Loan & Drawdowns: a Drawdown Workbench and a List of Drawdowns. Both
 * stay mounted, so switching tabs keeps each one's filters. Create Drawdown raises a real
 * LAS drawdown request (loanService.js). The List of Drawdowns is GET /api/sap/drawdowns,
 * re-read whenever the workspace changes (so a new drawdown shows with SAP's number), and
 * each Drawdown Request ID opens that drawdown's detail.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Tabs, inStatusTab } from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { getDrawdowns } from "../../api/endpoints.js";
import { useApiDrawdowns } from "./CheckerApprovalQueue.jsx";
import { DrawdownList } from "./DrawdownList.jsx";
import { DrawdownModal } from "./DrawdownModal.jsx";
import { DrawdownWorkbench } from "./DrawdownWorkbench.jsx";
import { createDrawdown, drawdownRows, loadFacilities, resubmitDrawdown } from "./loanService.js";
import { drawdownBlock, sanctionDrawdownProduct } from "../../utils/productTypes.js";
import { PORTAL_STAGES } from "../../utils/portalDrawdowns.js";
import { usePortalDrawdowns } from "./PortalDrawdown.jsx";
import { subscribeDrawdownEdit } from "./drawdownEdit.js";
import "./loans.css";
import { Skeleton } from "../../components/Skeleton.jsx";

export function LoanDrawdownsMaker() {
  const { data, reload, setModal, setNotice } = useWorkspace();
  const [view, setView] = useState("workbench"),
    [facilities, setFacilities] = useState(null),
    [error, setError] = useState(""),
    [target, setTarget] = useState(null),
    // Bumped by a resubmit: the List opens again on Pending, where the drawdown now is.
    [resubmits, setResubmits] = useState(0);
  const drawdowns = useApiDrawdowns(data, true);
  // Drawdowns customers requested on the portal: their workflow, by id (PortalDrawdown.jsx).
  const portal = usePortalDrawdowns();
  const listRows = drawdownRows(drawdowns.records).map((r) => (portal[r.id] ? { ...r, portal: portal[r.id] } : r));
  // A portal request returned to the customer is theirs to correct, not the maker's.
  const withCustomer = (r) => r.portal?.stage === PORTAL_STAGES.returned;
  // A portal request still with the maker opens with their actions (PortalDrawdown.jsx PortalMakerActions).
  const makerActs = (r) => r.portal?.stage === PORTAL_STAGES.maker && r.status === "Pending";
  // The maker's Edit from a drawdown's pop-up (drawdownEdit.js): the same editor as the List's Edit.
  useEffect(
    () =>
      subscribeDrawdownEdit((record) => {
        setModal(null);
        editReturned(record);
      }),
  );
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
    // A pending drawdown is edited in place (drawdownEdit); a returned one corrected and resubmitted.
    const editing = request && pendingRequest(request);
    const record = request ? await resubmitDrawdown(request, form, editing ? "drawdownEdit" : "drawdownResubmit") : await createDrawdown(facility, form);
    setTarget(null);
    if (request) setResubmits((n) => n + 1);
    /* The shared success notice, only once SAP has saved the request: the server's message
       names SAP's Drawdown Request No. as SAP gave it (command.controller.mjs). */
    // The outcome and the number only (human, 2026-10-29); without an SAP row, LAS's request id.
    setNotice(record.message || `Successfully ${editing ? "updated" : request ? "resubmitted" : "created"} — LAS request ${record.requestId}`);
    await reload();
    if (editing) await reopenDrawdown(request);
  }

  /* Save changes on the maker's Edit takes the maker back to the pop-up the Edit came from, now showing what was saved
     (human, 2026-11-21: "it must take me back to the last pop-up and not back to the table directly"). The drawdown is read
     again so the pop-up shows the saved values, not the ones it was opened with; when it cannot be read the maker is left on
     the list, as before. */
  async function reopenDrawdown(request) {
    const key = request.requestId || request.id;
    try {
      const fresh = await getDrawdowns();
      const row = drawdownRows(fresh.records)
        .map((r) => (portal[r.id] ? { ...r, portal: portal[r.id] } : r))
        .find((r) => (r.requestId || r.id) === key);
      if (row) openDrawdown(row);
    } catch {
      // The list is where the maker already is; the success notice has been shown.
    }
  }

  /* A drawdown still waiting for the checker, with LAS's request behind it (2026-11-17: the maker's
     Edit, as an application's Edit before approval). A portal request returned to its customer is not. */
  const pendingRequest = (rec) => String(rec?.status || "") === "Pending";
  const editable = (r) => r.status === "Pending" && r.requestId && !withCustomer(r);
  // The drawdown's own detail (DrawdownApproval.jsx through the request modal), from its API
  // record: a view only, except that a reversed drawdown offers Edit & Resubmit there (onEdit),
  // as an application does on the Sanction screen (human, 2026-10-27), and a pending one Edit
  // (2026-11-17), next to a portal request's own maker actions.
  const editFrom = (r, label) => ({
    onEdit: () => {
      setModal(null);
      editReturned(r.record);
    },
    editLabel: label,
  });
  const openDrawdown = (r) =>
    setModal({
      type: "request",
      id: r.requestId || r.id,
      drawdown: r.record,
      ...(inStatusTab("reversed", r.status) && r.requestId && !withCustomer(r)
        ? editFrom(r, "Edit & Resubmit")
        : editable(r)
          ? editFrom(r, "Edit")
          : makerActs(r)
            ? {}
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
    const first = sanctionDrawdownProduct(earlier, f.applicationId);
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
      setError("This drawdown's facility is not available for editing.");
      return;
    }
    setTarget({ facility, request });
  }

  // No attention count on the tabs (human, 2026-11-19: removed, as the sidebar's).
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
      <div hidden={view !== "workbench"}>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !facilities ? (
          <Skeleton variant="table" rows={5} label="Loading facilities" />
        ) : (
          <DrawdownWorkbench rows={rows} onDrawdown={startDrawdown} onFacility={openFacility} />
        )}
      </div>
      <div hidden={view !== "list"}>
        <DrawdownList
          key={resubmits}
          drawdowns={listRows}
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
