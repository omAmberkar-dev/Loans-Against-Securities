/*
 * The checker's Approval Queue on Loans & Drawdowns. Drawdowns come only from
 * GET /api/sap/drawdowns (SAP's LasDrawdown rows in live mode), never from LAS's own
 * copies, so a drawdown SAP does not hold is not listed. Other requests (release,
 * waiver, refund…) are LAS's own, as before. Re-read whenever the workspace changes, so
 * a decision shows at once.
 */
import { alphaOut } from "../../utils/sapNumber.js";
import React, { useEffect, useMemo, useState } from "react";
import { StatusTabs, inStatusTab } from "../../components/Tabs.jsx";
import { Badge } from "../../components/Badge.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { getDrawdowns } from "../../api/endpoints.js";
import { unpadded } from "../../forms/workflowForms.js";
import { date, num } from "../../utils/format.js";
import { facilityNoCol } from "../../tables/facilityNo.jsx";
import { applicationId } from "../../utils/display.js";

/* The drawdowns from the API: { loading } → { records } or { records: [], error }.
   Keyed on the workspace's content, not its object: the 10-second poll hands over a new
   object each time, and re-reading SAP's drawdowns (a whole workspace load and a facility
   read) when nothing changed only slowed every other SAP call. */
export function useApiDrawdowns(data, enabled) {
  const [state, setState] = useState({ loading: true, records: [], error: "" });
  const content = useMemo(() => JSON.stringify(data ?? null), [data]);
  useEffect(() => {
    if (!enabled) return;
    let open = true;
    getDrawdowns().then(
      (r) => open && setState({ loading: false, records: r.records, error: "" }),
      (e) => open && setState({ loading: false, records: [], error: e.message }),
    );
    return () => {
      open = false;
    };
  }, [content, enabled]);
  return state;
}

/* The queue's rows: each drawdown as its API record carries it, then LAS's other requests.
   proposalOf(applicationId) is that LAS application (its facility number). */
export function queueRows(drawdowns, requests, customerName, proposalOf = () => undefined) {
  return [
    ...drawdowns.map((d) => ({
      id: d.requestId || d.id,
      srNo: d.srNo,
      type: "Drawdown",
      facilityNo: d.sanctionNo || "",
      applicationId: d.proposalId || "",
      party: d.businessPartner ? `${unpadded(d.businessPartner)} – ${d.bpName || "–"}` : "–",
      amount: d.amount,
      createdAt: d.createdOn,
      createdBy: d.maker || "–",
      status: d.status,
      record: d,
    })),
    ...requests
      .filter((r) => r.type !== "Drawdown")
      .map((r) => ({
        id: r.id,
        srNo: "",
        type: r.type,
        facilityNo: proposalOf(r.proposalId)?.sanctionNo || "",
        applicationId: r.proposalId,
        party: customerName(r.proposalId),
        amount: r.amount,
        createdAt: r.createdAt,
        createdBy: r.createdBy,
        status: r.status,
      })),
  ];
}

/* The request's number: SAP's Drawdown Request ID (LasDrawdown SrNo) for a drawdown SAP holds;
   LAS's own REQ- reference only where SAP has none (a release, waiver or refund is LAS's
   own request), marked as such. The row's id stays LAS's key. */
const COLS = [
  {
    key: "srNo",
    label: "Request No",
    render: (r) => <b>{alphaOut(r.srNo) || r.id}</b>,
    export: (r) => r.srNo || r.id,
  },
  { key: "source", label: "Record source", render: (r) => r.srNo ? "SAP drawdown request" : "LAS request; not in SAP", export: (r) => r.srNo ? "SAP drawdown request" : "LAS request; not in SAP" },
  { key: "companyCode", label: "Company code", render: (r) => r.record?.companyCode || "", export: (r) => r.record?.companyCode || "" },
  { key: "type", label: "Type" },
  facilityNoCol(),
  { key: "applicationId", label: "Application ID", render: (r) => applicationId(r.applicationId), export: (r) => applicationId(r.applicationId) },
  { key: "party", label: "Business partner" },
  { key: "amount", label: "Amount", render: (r) => (r.amount == null ? "–" : num(r.amount)) },
  { key: "createdAt", label: "Raised", render: (r) => date(r.createdAt), export: (r) => date(r.createdAt) },
  { key: "createdBy", label: "Maker" },
  { key: "status", label: "Status", render: (r) => <Badge>{r.status}</Badge> },
];

/* By status (Tabs.jsx StatusTabs): Pending first, the requests waiting for a decision. */
export function CheckerApprovalQueue({ queue, rows, setModal }) {
  const [status, setStatus] = useState("pending");
  return (
    <Panel title="Drawdown approvals" subtitle="Disbursement requests awaiting credit sign-off">
      {queue.loading ? (
        <p className="ld-busy">
          <Loader label="Loading drawdowns" /> Loading drawdowns from SAP…
        </p>
      ) : (
        <>
          {queue.error && (
            <div className="error" role="alert">
              The drawdowns could not be loaded: {queue.error}
            </div>
          )}
          <StatusTabs active={status} onSelect={setStatus} count={(key) => rows.filter((r) => inStatusTab(key, r.status)).length} />
          <Table
            cols={COLS}
            rows={rows.filter((r) => inStatusTab(status, r.status))}
            name="Requests"
            onRow={(r) =>
              setModal(r.record ? { type: "request", id: r.id, drawdown: r.record } : { type: "request", id: r.id })
            }
          />
        </>
      )}
    </Panel>
  );
}
