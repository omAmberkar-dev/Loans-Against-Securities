/*
 * Customer onboarding → Change requests (2026-11-22, one list). Two things a customer asks for on the portal, in one table
 * laid out as Portal applications (PortalQueue.jsx), with a Request column that tells them apart:
 *
 *   Portal change  the changes to the customer's saved details (GET /api/portal/change-requests, queue=all); the user acts
 *                  in PortalChangeRequestDialog.jsx, as whichever queue the request is in.
 *   Details update the Demat or Bank details the customer asked LAS to add (GET /api/portal/details-requests?status=all).
 *                  Acted on in its row: the maker forwards a Requested one to the checker, or sends it back or declines it;
 *                  the checker approves a Forwarded one (the approval saves it to SAP), or sends it back or declines it
 *                  (server/integrations/portal-details-requests.mjs). Apply writes only the fields the customer's record holds empty.
 *
 * Pending is what waits for this user; Approved, Returned, Rejected and All as every stage.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Globe } from "lucide-react";
import { actOnPortalDetailsRequest, getPortalChangeRequests, getPortalDetailsRequests } from "../../api/endpoints.js";
import { StatusBadge as DetailsBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { READINESS } from "../../../server/services/customer-readiness-rules.mjs";
import { dateTime } from "../../utils/format.js";
import { stamp } from "../applications/PortalLoanApplicationDialog.jsx";
import { StatusBadge } from "./cqShared.jsx";
import { PortalChangeRequestDialog, changeStatus, fieldLabel } from "./PortalChangeRequestDialog.jsx";
import { PortalQueue } from "./PortalQueue.jsx";
import "../collections/collections.css";

const COLUMNS = [
  { key: "name", label: "Customer", width: "19%" },
  { key: "type", label: "Request", width: "12%" },
  { key: "what", label: "Changes / details", width: "22%" },
  { key: "contact", label: "Email / Customer No.", width: "15%" },
  { key: "requested_at", label: "Requested", width: "10%" },
  { key: "status", label: "Status", width: "12%" },
  { key: "action", label: "Action", width: "10%" },
];
const EMPTY = {
  pending: ["Nothing needs review", "Changes and details updates customers request on the portal will show up here."],
  approved: ["Nothing approved yet", "Changes the checker approves will show up here."],
  reversed: ["Nothing returned", "Requests returned to the customer or the maker will show up here."],
  rejected: ["Nothing rejected", "Requests rejected by the maker or the checker will show up here."],
  all: ["No change requests yet", "Changes and details updates customers request on the portal will show up here."],
};
const STATUS_TONE = { Requested: "blue", Forwarded: "amber", Returned: "amber", Applied: "green", Declined: "red" };
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const kindText = (kind) => READINESS[kind]?.title || kind;
/* [{ label, value }] in the order the record asks for them. */
const fieldsOf = (r) => (READINESS[r.kind]?.fields || []).filter((f) => r.values?.[f.key]).map((f) => ({ label: f.label, value: r.values[f.key], mono: f.mono }));
const valuesText = (r) => fieldsOf(r).map((f) => `${f.label}: ${f.value}`).join(", ");
const nameOfDetails = (r) => r.customerName || `customer ${r.partner}`;

export function PortalChangeRequests() {
  const { data, maker, checker, setNotice } = useWorkspace();
  const [changes, setChanges] = useState(null);
  const [details, setDetails] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(null); // a portal change request's id, while its dialog is open
  const [busy, setBusy] = useState("");
  const [declining, setDeclining] = useState(null); // a details update being declined
  const [sendingBack, setSendingBack] = useState(null); // a details update being sent back, { row }
  /* The role this user acts as on a change request: the queue it is in, when it is theirs. */
  const roleFor = (r) => ((r?.queue === "maker" && maker) || (r?.queue === "checker" && checker) ? r.queue : null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError("");
    return Promise.all([getPortalChangeRequests("all"), getPortalDetailsRequests("all")])
      .then(([c, d]) => {
        setChanges(c);
        setDetails(d.requests || []);
      })
      .catch((e) => setLoadError(e.message || String(e)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
  }, [load, data]);

  /* Both lists as one table's rows. A details update is the maker's while Requested, the checker's while Forwarded. */
  const rows = useMemo(() => {
    const changeRows = (changes || []).map((c) => ({
      id: `C-${c.id}`,
      kind: "change",
      raw: c,
      mine: !!roleFor(c),
      name: c.customer_name || `#${c.id}`,
      type: "Portal change",
      what: (c.changed_fields || []).map(fieldLabel).join(", "),
      contact: c.customer_email || "",
      requested_at: c.requested_at || "",
      status: c.status || "",
    }));
    const detailRows = (details || []).map((d) => ({
      id: `D-${d.id}`,
      kind: "details",
      raw: d,
      mine: (maker && d.status === "Requested") || (checker && d.status === "Forwarded"),
      name: nameOfDetails(d),
      type: "Details update",
      what: valuesText(d),
      contact: String(d.partner ?? ""),
      requested_at: d.requestedAt || "",
      status: d.status || "",
    }));
    return changes === null || details === null ? null : [...changeRows, ...detailRows];
  }, [changes, details, maker, checker]);

  const statusOf = (r) => {
    if (r.mine) return "Pending";
    if (r.kind === "change") return { approved: "Approved", returned: "Returned", rejected: "Rejected" }[String(r.status || "").toLowerCase()] || "In review";
    return { Applied: "Approved", Returned: "Returned", Declined: "Rejected" }[r.status] || "In review";
  };

  // The details update's action buttons, in its row (the same steps as its own list had).
  async function actDetails(r, action) {
    setBusy(r.id);
    setActionError("");
    try {
      await actOnPortalDetailsRequest(r.raw.id, { action });
      setNotice(
        action === "forward"
          ? `The ${kindText(r.raw.kind).toLowerCase()} update of ${nameOfDetails(r.raw)} was forwarded to the checker.`
          : `The ${kindText(r.raw.kind).toLowerCase()} of ${nameOfDetails(r.raw)} were saved to the customer's record in SAP.`,
      );
    } catch (e) {
      setActionError(e.message || String(e));
    } finally {
      setBusy("");
      load();
    }
  }
  async function sendBack(remark) {
    const d = sendingBack.row.raw;
    await actOnPortalDetailsRequest(d.id, { action: "send_back", remark });
    setSendingBack(null);
    setNotice(d.status === "Forwarded" ? `The update of ${nameOfDetails(d)} was sent back to the maker.` : `The update of ${nameOfDetails(d)} was sent back to the customer.`);
    load();
  }
  async function decline(remark) {
    const d = declining; // the raw details update being declined
    await actOnPortalDetailsRequest(d.id, { action: "decline", remark });
    setDeclining(null);
    setNotice(`The update of ${nameOfDetails(d)} was declined; the customer sees the reason.`);
    load();
  }

  const actionsOf = (r) => {
    if (r.kind !== "details" || !r.mine) return "";
    const forward = r.raw.status === "Requested";
    return (
      <span className="rr-actions" onClick={(e) => e.stopPropagation()}>
        {forward ? (
          <Button small onClick={() => actDetails(r, "forward")} loading={busy === r.id} disabled={!!busy}>
            Forward to Checker
          </Button>
        ) : (
          <Button small onClick={() => actDetails(r, "approve")} loading={busy === r.id} disabled={!!busy}>
            Approve
          </Button>
        )}
        <Button small warning onClick={() => setSendingBack({ row: r })} disabled={!!busy}>
          {forward ? "Send back to customer" : "Send back to maker"}
        </Button>
        <Button small secondary onClick={() => setDeclining(r.raw)} disabled={!!busy}>
          Decline
        </Button>
      </span>
    );
  };
  const cell = (r, key) => {
    if (key === "name") return undefined;
    if (key === "type")
      // Every row here came from the customer portal, so each carries the portal's globe, as in Customer requests.
      return (
        <span className={"cr-type " + r.kind} title="Requested on the customer portal">
          <Globe size={13} aria-hidden="true" /> {r.type}
        </span>
      );
    if (key === "requested_at") return r.kind === "change" ? stamp(r.requested_at, false) : r.requested_at ? dateTime(r.requested_at) : "—";
    if (key === "status")
      return r.kind === "change" ? (
        <StatusBadge value={changeStatus(r.status)} />
      ) : (
        <DetailsBadge tone={STATUS_TONE[r.status]}>{r.status}</DetailsBadge>
      );
    if (key === "contact") return r.kind === "details" ? dash(r.contact) : undefined;
    if (key === "action") return actionsOf(r);
    return undefined;
  };
  const openRaw = open != null ? changes?.find((c) => c.id === open) : undefined;

  return (
    <>
      <PortalQueue
        layoutKey="change-requests"
        columns={COLUMNS}
        rows={rows}
        error={loadError || actionError}
        loading={loading}
        onReload={load}
        statusOf={statusOf}
        cell={cell}
        nameOf={(r) => r.name}
        // A details update acts in its row; only a portal change request opens a dialog.
        onOpen={(r) => r.kind === "change" && setOpen(r.raw.id)}
        searchKeys={["id", "name", "contact", "what"]}
        searchLabel="Search change requests"
        searchPlaceholder="Search name, email or field..."
        what="change requests"
        empty={EMPTY}
      />
      {open != null && (
        <PortalChangeRequestDialog
          id={open}
          role={roleFor(openRaw)}
          onDone={(action, req, done) => {
            setNotice(`The change ${req.customer_name || `#${req.id}`} requested was ${done}.`);
            setOpen(null);
            load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {sendingBack && (
        <RemarksDialog
          kind="pushback"
          title={sendingBack.row.raw.status === "Forwarded" ? "Send back to maker" : "Send back to customer"}
          record={`the ${kindText(sendingBack.row.raw.kind).toLowerCase()} update of ${nameOfDetails(sendingBack.row.raw)}`}
          label={sendingBack.row.raw.status === "Forwarded" ? "Reason (the maker sees it)" : "Reason (the customer sees it)"}
          onClose={() => setSendingBack(null)}
          onSubmit={sendBack}
        />
      )}
      {declining && (
        <RemarksDialog
          kind="reject"
          title="Decline"
          record={`the ${kindText(declining.kind).toLowerCase()} update of ${nameOfDetails(declining)}`}
          label="Reason for declining (the customer sees it)"
          onClose={() => setDeclining(null)}
          onSubmit={decline}
        />
      )}
    </>
  );
}
