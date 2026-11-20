/*
 * Customer onboarding → Details updates: the Demat or Bank details a portal customer asked LAS to add to their record
 * (server/integrations/portal-details-requests.mjs). The customer is missing them (Demat before a sanction, Bank before a
 * drawdown) and cannot add them on the portal, so the request waits here as Requested. The maker applies it (Apply writes
 * the values to the customer's T009 record in SAP, only the fields it holds empty) or declines it with a reason the customer
 * sees. Checkers and admins read the list; they do not act.
 *
 *   GET  /api/portal/details-requests?status=all
 *   POST /api/portal/details-request-action { id, action: apply | decline, remark }
 */
import React, { useEffect, useState } from "react";
import { actOnPortalDetailsRequest, getPortalDetailsRequests } from "../../api/endpoints.js";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Panel } from "../../components/Panel.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { READINESS } from "../../../server/services/customer-readiness-rules.mjs";
import { dateTime } from "../../utils/format.js";
import "../collections/collections.css";

const STATUS_TONE = { Requested: "blue", Forwarded: "amber", Returned: "amber", Applied: "green", Declined: "red" };
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const kindText = (kind) => READINESS[kind]?.title || kind;
/* [{ label, value }] in the order the record asks for them. */
const fieldsOf = (r) => (READINESS[r.kind]?.fields || []).filter((f) => r.values?.[f.key]).map((f) => ({ label: f.label, value: r.values[f.key], mono: f.mono }));
const valuesText = (r) => fieldsOf(r).map((f) => `${f.label}: ${f.value}`).join(", ");
const nameOf = (r) => r.customerName || `customer ${r.partner}`;

export function PortalDetailsRequests() {
  const { maker, checker, setNotice } = useWorkspace();
  const [list, setList] = useState({ requests: null, error: "" });
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState(null);
  const [declining, setDeclining] = useState(null);
  const [sendingBack, setSendingBack] = useState(null); // { row, to: "maker" | "customer" } while its reason is asked

  async function load() {
    try {
      const r = await getPortalDetailsRequests("all");
      setList({ requests: r.requests || [], error: "" });
    } catch (e) {
      setList({ requests: [], error: e.message || String(e) });
    }
  }
  useEffect(() => {
    load();
  }, []);

  // The maker forwards a Requested update to the checker; the checker's Approve is the one that writes to SAP.
  async function act(r, action) {
    setBusy(r.id);
    setNote(null);
    try {
      await actOnPortalDetailsRequest(r.id, { action });
      const message =
        action === "forward"
          ? `The ${kindText(r.kind).toLowerCase()} update of ${nameOf(r)} was forwarded to the checker.`
          : `The ${kindText(r.kind).toLowerCase()} of ${nameOf(r)} were saved to the customer's record in SAP.`;
      setNote({ message });
      setNotice?.(message);
    } catch (e) {
      setNote({ error: e.message || String(e) });
    } finally {
      setBusy("");
      load();
    }
  }
  async function sendBack(remark) {
    const { row: r } = sendingBack;
    await actOnPortalDetailsRequest(r.id, { action: "send_back", remark });
    setSendingBack(null);
    setNote({ message: r.status === "Forwarded" ? `The update of ${nameOf(r)} was sent back to the maker.` : `The update of ${nameOf(r)} was sent back to the customer.` });
    load();
  }
  async function decline(remark) {
    const r = declining;
    await actOnPortalDetailsRequest(r.id, { action: "decline", remark });
    setDeclining(null);
    setNote({ message: `The update of ${nameOf(r)} was declined; the customer sees the reason.` });
    load();
  }

  const cols = [
    ...(maker || checker
      ? [
          {
            key: "action",
            label: "Action",
            render: (r) => {
              // Maker: forward, send back to the customer, or decline a Requested update.
              // Checker: approve, send back to the maker, or decline a Forwarded one.
              const mine = (maker && r.status === "Requested") || (checker && r.status === "Forwarded");
              if (!mine) return "";
              return (
                <span className="rr-actions" onClick={(e) => e.stopPropagation()}>
                  {maker ? (
                    <Button small onClick={() => act(r, "forward")} loading={busy === r.id} disabled={!!busy}>
                      Forward to Checker
                    </Button>
                  ) : (
                    <Button small onClick={() => act(r, "approve")} loading={busy === r.id} disabled={!!busy}>
                      Approve
                    </Button>
                  )}
                  <Button small warning onClick={() => setSendingBack({ row: r })} disabled={!!busy}>
                    {maker ? "Send back to customer" : "Send back to maker"}
                  </Button>
                  <Button small secondary onClick={() => setDeclining(r)} disabled={!!busy}>
                    Decline
                  </Button>
                </span>
              );
            },
            export: () => "",
          },
        ]
      : []),
    { key: "status", label: "Status", render: (r) => <StatusBadge tone={STATUS_TONE[r.status]}>{r.status}</StatusBadge>, export: (r) => r.status },
    { key: "partner", label: "Customer No.", render: (r) => dash(r.partner), export: (r) => r.partner },
    { key: "customerName", label: "Customer Name", render: (r) => dash(r.customerName), export: (r) => r.customerName || "" },
    { key: "kind", label: "Details", render: (r) => kindText(r.kind), export: (r) => kindText(r.kind) },
    {
      key: "values",
      label: "Fields to Add",
      render: (r) => (
        <span className="rr-receipts">
          {fieldsOf(r).map((f) => (
            <span key={f.label}>
              {f.label}: <b className={f.mono ? "mono" : undefined}>{f.value}</b>
            </span>
          ))}
        </span>
      ),
      export: valuesText,
    },
    { key: "requestedAt", label: "Requested At", render: (r) => dash(r.requestedAt ? dateTime(r.requestedAt) : ""), export: (r) => r.requestedAt || "" },
    {
      key: "decided",
      label: "Decision",
      render: (r) => {
        const last = (r.history || []).at(-1);
        return r.status === "Applied" ? `${last?.by || ""}${last?.note ? `: ${last.note}` : ""}` : r.status === "Declined" ? `${last?.by || ""}: ${r.remark}` : "—";
      },
      export: (r) => r.remark || "",
    },
  ];

  return (
    <Panel
      className="rc-card"
      title="Details Updates"
      subtitle={
        maker
          ? "Demat and Bank details customers asked LAS to add to their record. The maker forwards a request to the checker; the checker's Approve saves it to the customer's record in SAP (only fields it holds empty). Decline needs a reason the customer sees."
          : "Demat and Bank details customers asked LAS to add to their record. The maker forwards them; the checker approves or declines them."
      }
      action={
        <Button secondary small onClick={load}>
          Refresh
        </Button>
      }
    >
      {note?.message && (
        <p className="notice info" role="status">
          {note.message}
        </p>
      )}
      {(note?.error || list.error) && (
        <p className="rc-err" role="alert">
          {note?.error || list.error}
        </p>
      )}
      {list.requests === null ? (
        <Skeleton variant="table" rows={5} cols={6} label="Reading the details update requests" />
      ) : (
        <Table cols={cols} rows={list.requests} name="Details update requests" />
      )}
      {sendingBack && (
        <RemarksDialog
          kind="pushback"
          title={sendingBack.row.status === "Forwarded" ? "Send back to maker" : "Send back to customer"}
          record={`the ${kindText(sendingBack.row.kind).toLowerCase()} update of ${nameOf(sendingBack.row)}`}
          label={sendingBack.row.status === "Forwarded" ? "Reason (the maker sees it)" : "Reason (the customer sees it)"}
          onClose={() => setSendingBack(null)}
          onSubmit={sendBack}
        />
      )}
      {declining && (
        <RemarksDialog
          kind="reject"
          title="Decline"
          record={`the ${kindText(declining.kind).toLowerCase()} update of ${nameOf(declining)}`}
          label="Reason for declining (the customer sees it)"
          onClose={() => setDeclining(null)}
          onSubmit={decline}
        />
      )}
    </Panel>
  );
}
