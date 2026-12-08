/*
 * Loan Closure (human, 2026-11-17): its own sidebar page listing the facilities ready to close, so the maker
 * need not open each one to find out. A row is a facility (the unit of closure) that is past maturity on the
 * Key Date, every drawdown loan of it, with nothing outstanding in SAP: no dues, no principal, no flows ahead.
 * One whose customer holds an excess is listed too, highlighted: it cannot be closed until the excess is
 * refunded, so its button is off. The server works the list out (GET /api/closure/ready, services/closure-ready.mjs).
 *
 * The Key Date stands in for today while this is tested. It only decides which facilities have matured.
 *
 * The last column's button is the facility popup's own Initiate Closure (modals/details/ClosureSection.jsx
 * InitiateDialog): the maker reviews the two final documents and sends the closure to the checker.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { actOnPortalClosure, getClosureReady, getPortalClosureRequests } from "../api/endpoints.js";
import { Badge } from "../components/Badge.jsx";
import { RemarksDialog } from "../components/RemarksDialog.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ClosureDecision, ClosureResubmit, InitiateDialog } from "../modals/details/ClosureSection.jsx";
import { CLOSURE_STATUS, closureOf, isOpenClosure } from "../utils/closure.js";
import { date, num } from "../utils/format.js";
import "./collections/collections.css";
import { Skeleton } from "../components/Skeleton.jsx";

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/* The facility, when it can still be closed from here: active, with no closure under way. */
const closable = (p, closures) => !!p && p.stage === 80 && !isOpenClosure(closureOf(p, closures));

export function ClosurePage() {
  const { checker, data, maker, setModal } = useWorkspace();
  const [keyDate, setKeyDate] = useState(localToday);
  const [reads, setReads] = useState(0);
  const [state, setState] = useState({ rows: null, loading: !!keyDate, error: "" });
  // The facility whose documents the maker is reviewing (its id).
  const [target, setTarget] = useState("");
  // The customers' closure requests from the portal (portal-closures.mjs): read again when a closure appears or changes, so a request the
  // maker just initiated, or the checker just decided, moves on at once.
  const [asked, setAsked] = useState({ rows: null, error: "" });
  const [declining, setDeclining] = useState(null);
  const [returning, setReturning] = useState(null);
  const [askedNote, setAskedNote] = useState("");
  const loadAsked = useCallback(() => {
    getPortalClosureRequests().then(
      (r) => setAsked({ rows: r.requests || [], error: "" }),
      (e) => setAsked((a) => ({ rows: a.rows, error: e.message || "The customers' requests could not be read." })),
    );
  }, []);
  const closuresKey = (data.closures || []).map((c) => `${c.id}:${c.status}`).join("|");
  useEffect(() => {
    if (maker || checker) loadAsked();
  }, [maker, checker, loadAsked, closuresKey, reads]);
  // The maker's pushback: logged as a CLOSURE_REQ round in SAP; the customer corrects and resubmits it.
  async function returnToCustomer(remark) {
    const r = returning;
    await actOnPortalClosure(r.id, { action: "return", remark });
    setReturning(null);
    setAskedNote(`The customer's closure request for Facility ${r.sanctionNo} was returned to them for correction; they see your remark.`);
    loadAsked();
  }
  async function decline(remark) {
    const r = declining;
    await actOnPortalClosure(r.id, { action: "decline", remark });
    setDeclining(null);
    setAskedNote(`The customer's closure request for Facility ${r.sanctionNo} was declined; the customer sees the reason.`);
    loadAsked();
  }

  useEffect(() => {
    if (!keyDate) {
      setState({ rows: null, loading: false, error: "" });
      return undefined;
    }
    let live = true;
    setState((s) => ({ ...s, loading: true, error: "" }));
    getClosureReady(keyDate).then(
      (r) => live && setState({ rows: r.rows || [], loading: false, error: "" }),
      (e) => live && setState({ rows: null, loading: false, error: e.message || "The list could not be read from SAP." }),
    );
    return () => {
      live = false;
    };
  }, [keyDate, reads]);

  /* The list as the server read it, less the facilities that have since got a closure under way (the
     workspace is read again after an Initiate, so the row goes at once). */
  const rows = useMemo(
    () => (state.rows || []).filter((r) => closable(data.proposals.find((p) => p.id === r.id), data.closures)),
    [state.rows, data.proposals, data.closures],
  );
  const targetFacility = data.proposals.find((p) => p.id === target);
  const dialogOpen = !!target && closable(targetFacility, data.closures);
  // The Initiate went through (the facility has a closure now): the review closes by itself.
  useEffect(() => {
    if (target && !dialogOpen) setTarget("");
  }, [target, dialogOpen]);

  /* The checker's table (human, 2026-11-18): the closures the maker initiated, waiting for the decision. An
     Approve sends the unpledge request to TPI (the closure steps, integrations/closure-processor.mjs). */
  const waiting = useMemo(
    () =>
      (data.closures || [])
        .filter((c) => c.status === CLOSURE_STATUS.pending)
        .map((c) => {
          const p = data.proposals.find((x) => x.id === c.proposalId);
          return { ...c, customerName: p?.partnerDesc || "", sanction: p?.sanction ?? null };
        }),
    [data.closures, data.proposals],
  );
  const waitingCols = [
    { key: "sanctionNo", label: "Sanction No", link: true },
    { key: "customerName", label: "Customer" },
    { key: "sanction", label: "Sanctioned Amount", amount: true, total: false, render: (r) => num(r.sanction) },
    { key: "initiatedBy", label: "Initiated By" },
    { key: "initiatedOn", label: "Initiated On", render: (r) => date(r.initiatedOn), sortValue: (r) => r.initiatedOn },
    { key: "remarks", label: "Remarks" },
    {
      key: "action",
      label: "Decision",
      required: true,
      render: (r) => (
        <span className="button-row">
          <ClosureDecision closure={r} />
          <ClosureResubmit closure={r} />
        </span>
      ),
      export: () => "",
    },
  ];

  /* The customers' requests (human, 2026-11-23): those still with the maker first, each opening the same Initiate Closure review as the
     facility's popup; a request LAS cannot close yet says why in the button's hint. Later ones show where the closure stands. */
  const requestRows = asked.rows || [];
  const waitingForMaker = requestRows.filter((r) => r.waiting).length;
  const requestCols = [
    { key: "sanctionNo", label: "Sanction No", link: true },
    { key: "customerName", label: "Customer", render: (r) => [r.customer, r.customerName].filter(Boolean).join(" – ") || "—" },
    { key: "amount", label: "Sanctioned Amount", amount: true, total: false, render: (r) => num(r.amount) },
    { key: "requestedAt", label: "Requested On", render: (r) => date(String(r.requestedAt || "").slice(0, 10)), sortValue: (r) => r.requestedAt || "" },
    { key: "note", label: "Customer's Remarks", render: (r) => r.note || "—" },
    {
      key: "status",
      label: "Status",
      render: (r) => <Badge tone={r.status === "Approved" ? "green" : r.status === "Rejected" ? "red" : "amber"}>{r.status}</Badge>,
      export: (r) => r.status,
    },
    { key: "remark", label: "Reason", render: (r) => r.remark || "—" },
    {
      key: "action",
      label: "Action",
      required: true,
      render: (r) =>
        !r.waiting ? (
          ""
        ) : !maker ? (
          <span className="muted">Maker only</span>
        ) : (
          <span className="button-row" onClick={(e) => e.stopPropagation()}>
            <span title={r.blocker || undefined}>
              <Button type="button" small secondary disabled={!!r.blocker || !closable(data.proposals.find((p) => p.id === r.proposalId), data.closures)} onClick={() => setTarget(r.proposalId)}>
                Initiate Closure
              </Button>
            </span>
            <Button type="button" small secondary onClick={() => setReturning(r)}>
              Return to customer
            </Button>
            <Button type="button" small secondary onClick={() => setDeclining(r)}>
              Decline
            </Button>
          </span>
        ),
      export: () => "",
    },
  ];

  const withExcess = rows.filter((r) => r.excess > 0).length;
  const cols = [
    { key: "sanctionNo", label: "Sanction No", link: true },
    { key: "customerName", label: "Customer", render: (r) => [r.customer, r.customerName].filter(Boolean).join(" – ") || "—" },
    { key: "companyCode", label: "Company Code" },
    { key: "sanction", label: "Sanctioned Amount", amount: true, total: false, render: (r) => num(r.sanction) },
    { key: "reason", label: "Ready Because" },
    { key: "maturity", label: "Last Maturity", render: (r) => (r.maturity ? date(r.maturity) : "—"), sortValue: (r) => r.maturity || "" },
    { key: "daysPastMaturity", label: "Days Past Maturity", numeric: true, total: false },
    {
      key: "excess",
      label: "Excess Balance",
      numeric: true,
      total: false,
      keep: true,
      render: (r) => (r.excess > 0 ? <Badge tone="amber">Excess {num(r.excess)}</Badge> : "—"),
      export: (r) => r.excess || 0,
    },
    {
      key: "action",
      label: "Action",
      required: true,
      render: (r) =>
        !maker ? (
          <span className="muted">Maker only</span>
        ) : (
          <span title={r.excess > 0 ? "The customer holds an excess balance on this facility. Refund it before it can be closed." : undefined}>
            <Button type="button" small secondary disabled={r.excess > 0} onClick={() => setTarget(r.id)}>
              Initiate Closure
            </Button>
          </span>
        ),
      export: () => "",
    },
  ];

  return (
    <div className="rc-workflow">
      {checker && (
        <Panel
          className="rc-card"
          title="Requested for Closure"
          subtitle={`${waiting.length} ${waiting.length === 1 ? "closure" : "closures"} initiated by the maker, waiting for your decision`}
        >
          <Table
            name="Closures Pending Approval"
            layoutId="closure-pending"
            cols={waitingCols}
            rows={waiting}
            rowKey={(r) => r.id}
            onRow={(r) => setModal({ type: "proposal", id: r.proposalId })}
            initialSort={[{ col: "initiatedOn", desc: true }]}
            grouping={false}
            units={false}
            emptyMessage="No loan closures are awaiting approval."
          />
        </Panel>
      )}
      {(maker || checker) && asked.rows && (
        <Panel
          className="rc-card"
          title="Customer Closure Requests"
          subtitle={`${waitingForMaker} ${waitingForMaker === 1 ? "request" : "requests"} from customers in the portal waiting for the maker`}
        >
          {askedNote && (
            <p className="rc-criteria-note" role="status">
              {askedNote}
            </p>
          )}
          <Table
            name="Customer Closure Requests"
            layoutId="closure-customer-requests"
            cols={requestCols}
            rows={requestRows}
            rowKey={(r) => r.id}
            onRow={(r) => setModal({ type: "proposal", id: r.proposalId })}
            initialSort={[{ col: "requestedAt", desc: true }]}
            grouping={false}
            units={false}
            emptyMessage="No customer has asked for a loan closure."
          />
        </Panel>
      )}
      {asked.error && !asked.rows && (maker || checker) && (
        <p className="rc-err rc-criteria-note" role="alert">
          The customers' closure requests could not be read: {asked.error}
        </p>
      )}
      {maker && (
      <>
      <Panel
        className="rc-card"
        title="Selection Criteria"
        action={
          <Button type="button" secondary small onClick={() => setReads((n) => n + 1)} disabled={!keyDate || state.loading}>
            Refresh
          </Button>
        }
      >
        <div className="rc-criteria closure-criteria">
          <label className="field">
            <span>
              Key Date<em> *</em>
            </span>
            <input type="date" aria-label="Key Date" value={keyDate} onChange={(e) => setKeyDate(e.target.value)} aria-invalid={!keyDate} />
          </label>
          <div className="rc-criteria-actions">
            <Button type="button" secondary small onClick={() => setKeyDate(localToday())} disabled={keyDate === localToday()}>
              Today
            </Button>
          </div>
        </div>
        {state.loading && (
          <Skeleton variant="table" rows={4} label="Reading each facility's dues from SAP" />
        )}
        {state.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            The list could not be read from SAP: {state.error}{" "}
            <button type="button" className="text-button" onClick={() => setReads((n) => n + 1)}>
              Retry
            </button>
          </p>
        )}
      </Panel>

      <Panel
        className="rc-card"
        title="Ready for Closure"
        subtitle={
          state.rows
            ? `${rows.length} ${rows.length === 1 ? "facility" : "facilities"} undrawn, fully closed or past maturity, with nothing outstanding${withExcess ? `, ${withExcess} with an excess to refund first` : ""}`
            : "Facilities undrawn, fully closed or past maturity, with nothing outstanding"
        }
      >
        {/* Reading SAP the first time: the table's shape (human, 2026-11-19: skeletons across the app). */}
        {state.loading && !state.rows ? (
          <Skeleton variant="table" rows={6} cols={8} label="Reading the facilities ready for closure from SAP" />
        ) : (
          <Table
            name="Loan closure"
            layoutId="closure-ready"
            cols={cols}
            rows={rows}
            rowKey={(r) => r.id}
            rowClass={(r) => (r.excess > 0 ? "closure-excess-row" : "")}
            initialSort={[{ col: "maturity", desc: false }]}
            grouping={false}
            units={false}
            emptyMessage={state.error ? "The list could not be read." : "No facility is ready for closure on this Key Date."}
          />
        )}
      </Panel>
      </>
      )}

      {dialogOpen && <InitiateDialog p={targetFacility} onClose={() => setTarget("")} />}
      {returning && (
        <RemarksDialog
          kind="pushback"
          title="Return to customer"
          record={`the customer's closure request for Facility ${returning.sanctionNo}`}
          label="Remarks for the customer (they see them)"
          placeholder="What the customer should correct before resubmitting."
          minLength={10}
          maxLength={500}
          onClose={() => setReturning(null)}
          onSubmit={returnToCustomer}
        />
      )}
      {declining && (
        <RemarksDialog
          kind="reject"
          title="Decline"
          record={`the customer's closure request for Facility ${declining.sanctionNo}`}
          label="Reason for declining (the customer sees it)"
          onClose={() => setDeclining(null)}
          onSubmit={decline}
        />
      )}
    </div>
  );
}
