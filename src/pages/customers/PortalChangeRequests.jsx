/*
 * Customer onboarding → Portal change requests: the changes customers request on the Customer
 * Onboarding portal to their saved details, read through the LAS server
 * (GET /api/portal/change-requests, queue=all) and laid out as Portal applications (PortalQueue.jsx).
 * Pending is what waits for this user (the maker's queue, or the checker's; an admin, who holds
 * both roles, both); Approved, Reversed (returned to the customer), Rejected and All as every
 * stage. The user acts as whichever queue a request is in (PortalChangeRequestDialog.jsx).
 */
import React, { useCallback, useEffect, useState } from "react";
import { getPortalChangeRequests } from "../../api/endpoints.js";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { stamp } from "../applications/PortalLoanApplicationDialog.jsx";
import { StatusBadge } from "./cqShared.jsx";
import { PortalChangeRequestDialog, changeStatus, fieldLabel } from "./PortalChangeRequestDialog.jsx";
import { PortalQueue } from "./PortalQueue.jsx";

const COLUMNS = [
  { key: "customer_name", label: "Customer", width: "22%" },
  { key: "customer_email", label: "Email", width: "18%" },
  { key: "changed_fields", label: "Changed Fields", width: "26%" },
  { key: "requested_at", label: "Requested", width: "11%" },
  { key: "status", label: "Status", width: "13%" },
];
const EMPTY = {
  pending: ["Nothing needs review", "Changes customers request on the portal will show up here."],
  approved: ["No approved change requests", "Changes the checker approves will show up here."],
  reversed: ["No returned change requests", "Changes returned to the customer will show up here."],
  rejected: ["No rejected change requests", "Changes rejected by the maker or the checker will show up here."],
  all: ["No portal change requests yet", "Changes customers request on the portal will show up here."],
};
const fieldsText = (r) => (r.changed_fields || []).map(fieldLabel).join(", ");

export function PortalChangeRequests() {
  const { data, maker, checker, setNotice } = useWorkspace();
  const [rows, setRows] = useState(null);
  const [error, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(null);
  /* The role this user acts as on a request: the queue it is in, when it is theirs. */
  const roleFor = (r) => ((r?.queue === "maker" && maker) || (r?.queue === "checker" && checker) ? r.queue : null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError("");
    return getPortalChangeRequests("all")
      .then(setRows)
      .catch((e) => setLoadError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
  }, [load, data]);

  const statusOf = (r) => {
    if (roleFor(r)) return "Pending";
    return { approved: "Approved", returned: "Returned", rejected: "Rejected" }[String(r.status || "").toLowerCase()] || "In review";
  };
  const cell = (r, key) =>
    key === "customer_name"
      ? undefined
      : key === "changed_fields"
        ? fieldsText(r)
        : key === "requested_at"
          ? stamp(r.requested_at, false)
          : key === "status"
            ? <StatusBadge value={changeStatus(r.status)} />
            : undefined;
  const openRow = rows?.find((r) => r.id === open);

  return (
    <>
      <PortalQueue
        layoutKey="portal-change-requests"
        columns={COLUMNS}
        rows={rows}
        error={error}
        loading={loading}
        onReload={load}
        statusOf={statusOf}
        cell={cell}
        nameOf={(r) => r.customer_name || `#${r.id}`}
        onOpen={(r) => setOpen(r.id)}
        searchKeys={["id", "customer_name", "customer_email"]}
        searchLabel="Search portal change requests"
        searchPlaceholder="Search name or email..."
        what="portal change requests"
        empty={EMPTY}
      />
      {open != null && (
        <PortalChangeRequestDialog
          id={open}
          role={roleFor(openRow)}
          onDone={(action, req, done) => {
            setNotice(`The change ${req.customer_name || `#${req.id}`} requested was ${done}.`);
            setOpen(null);
            load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
