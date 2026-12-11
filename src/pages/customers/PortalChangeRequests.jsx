/*
 * Customer onboarding → Change requests (2026-11-22, one list). Two things a customer asks for on the portal, in one table
 * laid out as Portal applications (PortalQueue.jsx), with a Request column that tells them apart:
 *
 *   Portal change  the changes to the customer's saved details (GET /api/portal/change-requests, queue=all); the user acts
 *                  in PortalChangeRequestDialog.jsx, as whichever queue the request is in.
 *   Details update the Demat or Bank details the customer asked LAS to add (GET /api/portal/details-requests?status=all).
 *                  Acted on in PortalDetailsRequestDialog.jsx: the maker forwards a Requested one to the checker, or sends it
 *                  back or declines it; the checker approves a Forwarded one (the approval saves it to SAP), or sends it back
 *                  or declines it (server/integrations/portal-details-requests.mjs). Apply writes only the fields the
 *                  customer's record holds empty.
 *
 * Clicking a customer's name opens the request; the list has no action buttons (2026-11-23). A details update's name is the
 * customer's name in SAP, read from the workspace's customers.
 *
 * Pending is what waits for this user; Approved, Returned, Rejected and All as every stage.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Globe } from "lucide-react";
import { getPortalChangeRequests, getPortalDetailsRequests } from "../../api/endpoints.js";
import { StatusBadge as DetailsBadge } from "../../components/Badge.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { dateTime } from "../../utils/format.js";
import { stamp } from "../applications/PortalLoanApplicationDialog.jsx";
import { StatusBadge } from "./cqShared.jsx";
import { PortalChangeRequestDialog, changeStatus, fieldLabel } from "./PortalChangeRequestDialog.jsx";
import { PortalDetailsRequestDialog, STATUS_TONE, detailsRoleOf, kindText, valuesText } from "./PortalDetailsRequestDialog.jsx";
import { PortalQueue } from "./PortalQueue.jsx";
import "../collections/collections.css";

const COLUMNS = [
  { key: "name", label: "Customer", width: "22%" },
  { key: "type", label: "Request", width: "13%" },
  { key: "what", label: "Changes / details", width: "27%" },
  { key: "contact", label: "Email / Customer No.", width: "16%" },
  { key: "requested_at", label: "Requested", width: "12%" },
  { key: "status", label: "Status", width: "10%" },
];
const EMPTY = {
  pending: ["Nothing needs review", "Changes and details updates customers request on the portal will show up here."],
  approved: ["Nothing approved yet", "Changes the checker approves will show up here."],
  reversed: ["Nothing returned", "Requests returned to the customer or the maker will show up here."],
  rejected: ["Nothing rejected", "Requests rejected by the maker or the checker will show up here."],
  all: ["No change requests yet", "Changes and details updates customers request on the portal will show up here."],
};
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
/* A partner number without its leading zeros, as SAP and the screens write it differently. */
const unpadded = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

export function PortalChangeRequests() {
  const { data, maker, checker, setNotice } = useWorkspace();
  const [changes, setChanges] = useState(null);
  const [details, setDetails] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(null); // the row open in its dialog: its id ("C-…" or "D-…")
  /* The role this user acts as on a portal change request: the queue it is in, when it is theirs. */
  const roleFor = (r) => ((r?.queue === "maker" && maker) || (r?.queue === "checker" && checker) ? r.queue : null);
  /* The customer's name in SAP, by partner number. */
  const nameOfPartner = (partner) => (data?.customers || []).find((c) => unpadded(c.sapCustomer || c.id) === unpadded(partner))?.name || "";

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
      name: c.customer_name || nameOfPartner(c.customer_no) || "Name not sent by the portal",
      type: "Portal change",
      what: (c.changed_fields || []).map(fieldLabel).join(", "),
      contact: c.customer_email || "",
      requested_at: c.requested_at || "",
      status: c.status || "",
      twins: c.duplicate_of || [],
    }));
    const detailRows = (details || []).map((d) => ({
      id: `D-${d.id}`,
      kind: "details",
      raw: d,
      mine: !!detailsRoleOf(d, { maker, checker }),
      name: nameOfPartner(d.partner) || d.customerName || "Name not in SAP",
      type: "Details update",
      what: valuesText(d),
      contact: String(d.partner ?? ""),
      requested_at: d.requestedAt || "",
      status: d.status || "",
      twins: d.duplicateOf || [],
    }));
    return changes === null || details === null ? null : [...changeRows, ...detailRows];
  }, [changes, details, maker, checker, data]);

  const statusOf = (r) => {
    if (r.mine) return "Pending";
    if (r.kind === "change") return { approved: "Approved", returned: "Returned", rejected: "Rejected" }[String(r.status || "").toLowerCase()] || "In review";
    return { Applied: "Approved", Returned: "Returned", Declined: "Rejected" }[r.status] || "In review";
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
    // An open request sharing a detail with another open one of the customer: flagged on both rows, so the maker rejects one first.
    if (key === "what" && r.twins.length)
      return (
        <>
          {r.what}{" "}
          <DetailsBadge tone="red" title="Another open request of this customer covers the same detail. Reject one before approving the other.">
            Duplicate of {r.twins.map((t) => `#${t.id}`).join(", ")}
          </DetailsBadge>
        </>
      );
    return undefined;
  };
  const openRow = rows?.find((r) => r.id === open) || null;

  return (
    <>
      <PortalQueue
        layoutKey="change-requests"
        columns={COLUMNS}
        rows={rows}
        error={loadError}
        loading={loading}
        onReload={load}
        statusOf={statusOf}
        cell={cell}
        nameOf={(r) => r.name}
        onOpen={(r) => setOpen(r.id)}
        searchKeys={["id", "name", "contact", "what"]}
        searchLabel="Search change requests"
        searchPlaceholder="Search name, email or field..."
        what="change requests"
        empty={EMPTY}
      />
      {openRow?.kind === "change" && (
        <PortalChangeRequestDialog
          id={openRow.raw.id}
          role={roleFor(openRow.raw)}
          seed={openRow}
          onDone={(action, req, done) => {
            setNotice(`The change ${req.customer_name || `#${req.id}`} requested was ${done}.`);
            setOpen(null);
            load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {openRow?.kind === "details" && (
        <PortalDetailsRequestDialog
          request={openRow.raw}
          name={openRow.name}
          role={detailsRoleOf(openRow.raw, { maker, checker })}
          onDone={(message) => {
            setNotice(message);
            setOpen(null);
            load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
