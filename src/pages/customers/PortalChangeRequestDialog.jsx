/*
 * One change a customer requested on the Customer Onboarding portal to their saved details, read
 * through the LAS server (GET /api/portal/change-request): each changed field with what LAS holds
 * now and what the customer asks for, a warning when it cannot be applied (`locked`: the
 * customer's loan is disbursed, or LAS could not confirm it), the request and its history, in
 * the shared preview dialog (as PortalApplicationDialog.jsx).
 *
 * The actions of the queue it is in (`role`, POST /api/portal/change-action):
 *  - maker: Reject, Return to Customer (each with a remark), Forward to Checker;
 *  - checker: Reject, Return to Maker (each with a remark), Approve (after a confirm).
 * Forward and Approve wait while the request is locked. The server's refusal (409: another
 * checker must approve, the loan is disbursed, it moved meanwhile) shows in the dialog.
 */
import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCcw, Send, XCircle } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { details, section } from "../../modals/details/detailsGrid.jsx";
import { actOnPortalChangeRequest, getPortalChangeRequest } from "../../api/endpoints.js";
import { PortalHistory, stamp } from "../applications/PortalLoanApplicationDialog.jsx";
import { StatusBadge } from "./cqShared.jsx";
import { Tabs } from "../../components/Tabs.jsx";
import { PortalConfirmDialog, PortalRemarkDialog } from "./PortalRemarkDialog.jsx";
import "../../styles/portalReview.css";

/* The portal's column names, as the customer's details read everywhere else in LAS. */
export const FIELD_LABELS = {
  vendor_legal_name: "Customer Legal Name",
  vendor_type: "Customer Type",
  title: "Title",
  name: "Contact Person",
  email: "Email",
  contact_no: "Contact No",
  street: "Street",
  city: "City",
  district: "District",
  region: "State",
  postal_code: "Postal Code",
  country: "Country",
  account_holder_name: "Account Holder",
  bank_name: "Bank",
  branch_name: "Branch",
  bank_account_no: "Account No",
  ifsc_code: "IFSC",
  msme_status: "MSME Status",
  udyam_number: "Udyam No",
  cin: "CIN",
  aadhaar_no: "Aadhaar No",
  gstin: "GSTIN",
  pan: "PAN",
  year_established: "Year Established",
  currency: "Currency",
  registration_number: "Registration No",
  demat_id: "Demat ID",
  dp_id: "DP ID",
  bo_id: "BO ID",
  depository: "Depository",
};
/* A column name the list does not know: "some_field" → "Some field". */
export const fieldLabel = (key) =>
  FIELD_LABELS[key] || String(key || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/* The request's status in the queue's words. */
export const changeStatus = (status) =>
  ({
    "update requested": "With maker",
    "sent for approval": "With checker",
    approved: "Approved",
    rejected: "Rejected",
    returned: "Returned to customer",
  })[String(status || "").toLowerCase()] || status;

const shown = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

const DONE = {
  forward: "forwarded to the checker",
  approve: "approved",
  reject: "rejected",
  return: { maker: "returned to the customer", checker: "returned to the maker" },
};

/* `role`: the queue the request is in, when this user may act there (maker | checker), else null. */
export function PortalChangeRequestDialog({ id, role, seed, onDone, onClose }) {
  const [req, setReq] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState("details");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(""); // "reject" | "return" | "approve"

  const load = () => {
    setLoadError("");
    getPortalChangeRequest(id).then(setReq, (e) => setLoadError(e.message));
  };
  useEffect(load, [id]);

  async function act(action, remark) {
    setBusy(action);
    setError("");
    try {
      await actOnPortalChangeRequest(req.id, { role, action, remark });
      const done = DONE[action];
      onDone(action, req, typeof done === "object" ? done[role] : done);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }

  // The list's row (`seed`) shows the name, status and actions at once; the portal's read fills in the rest.
  const name = req?.customer_name || seed?.name || "Portal change request";
  const status = req?.status ?? seed?.status;
  const oldValues = req?.old_values || {};
  const newValues = req?.new_values || {};
  const current = req?.current_values || {};
  const fields = req ? (req.changed_fields?.length ? req.changed_fields : Object.keys(newValues)) : [];
  const who = req && { eyebrow: "Portal change request", name, sub: `#${req.id} · ${req.customer_email || ""}` };
  const maker = role === "maker";

  return (
    <>
      <Modal
        title={name}
        subtitle={
          <span className="record-sub">
            {req?.customer_no && <span className="record-sub-text">Customer No. {req.customer_no}</span>}
            {status && <StatusBadge value={changeStatus(status)} />}
          </span>
        }
        wide="preview" className="cr-pop"
        art="onboarding"
        onClose={() => !asking && onClose()}
      >
        <div className="modal-body record-body">
          {(error || loadError) && (
            <div className="error" role="alert">
              {error || loadError}{" "}
              {loadError && (
                <button type="button" className="text-button" onClick={load}>
                  Retry
                </button>
              )}
            </div>
          )}
          {!req ? (
            !loadError && <Skeleton variant="form" rows={4} label="Loading the change request from the portal" />
          ) : (
            <>
              {role && (
                <p className="muted" role="note">
                  Interim: until SAP publishes its own change-request actions, LAS sets this change's status itself. SAP's actions will replace it.
                </p>
              )}
              <Tabs sub items={[["details", "Details"], ["history", "History"]]} active={tab} onSelect={setTab} />
              {tab === "details" && (
              <>
              {req.locked && (
                <div className="prv-warning" role="note">
                  <AlertTriangle size={16} />
                  <span>
                    This change cannot be applied now
                    {req.locked_reason ? `: ${req.locked_reason}` : ": the customer's loan is disbursed, or LAS could not confirm it is not"}.
                    It can still be returned or rejected.
                  </span>
                </div>
              )}
              {req.changed_since_requested?.length > 0 && (
                <div className="prv-warning" role="note">
                  <AlertTriangle size={16} />
                  <span>
                    The record changed since this was requested ({req.changed_since_requested.map(fieldLabel).join(", ")}): it no longer holds what the
                    customer saw. Approving would overwrite it, so it is refused. Reject or return the request instead.
                  </span>
                </div>
              )}
              {req.locked_fields?.length > 0 && (
                <div className="prv-warning" role="note">
                  <AlertTriangle size={16} />
                  <span>
                    This change asks for {req.locked_fields.map(fieldLabel).join(", ")}, which a change request may not change. It cannot be
                    approved: return or reject it.
                  </span>
                </div>
              )}
              {section(
                "Requested Changes",
                fields.length === 0 ? (
                  <p className="muted">No changed fields listed.</p>
                ) : (
                  <div className="prv-table-wrap">
                    <table className="prv-table prv-compare" aria-label="Requested changes">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>Current</th>
                          <th>Requested</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map((f) => {
                          const now = shown(f in current ? current[f] : oldValues[f]);
                          const asked = shown(newValues[f]);
                          return (
                            <tr key={f} className={now !== asked ? "changed" : undefined}>
                              <td>{fieldLabel(f)}</td>
                              <td>{now || <span className="empty">Not on record</span>}</td>
                              <td className="requested">{asked || <span className="empty">Not given</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ),
              )}
              </>
              )}
              {tab === "history" && (
                <>
                {details(
                  [
                    ["Request ID", `#${req.id}`],
                    ["Customer", req.customer_name],
                    ["Email", req.customer_email],
                    ["Portal Customer", req.portal_customer_id],
                    ["Status", changeStatus(req.status)],
                    ["Requested", stamp(req.requested_at)],
                    ["Maker", req.maker_actor],
                    ["Checker", req.checker_actor],
                    ["Updated", stamp(req.updated_at)],
                    ["Rejection / Return Reason", req.rejection_reason],
                  ],
                  "Request",
                )}
                <PortalHistory history={req.history} />
                </>
              )}
            </>
          )}
        </div>
        <footer className="modal-foot record-foot">
          <Button secondary onClick={() => !asking && onClose()}>
            Close
          </Button>
          <span className="record-actions">
            {role && (
              <>
                <Button secondary danger disabled={!!busy || !req} onClick={() => setAsking("reject")}>
                  <XCircle size={14} /> Reject
                </Button>
                <Button warning disabled={!!busy || !req} onClick={() => setAsking("return")}>
                  <RotateCcw size={14} /> {maker ? "Return to Customer" : "Return to Maker"}
                </Button>
                {maker ? (
                  <Button
                    loading={busy === "forward"}
                    disabled={!!busy || !req || !!req.locked}
                    tip={req?.locked ? "Locked: it cannot be applied now." : undefined}
                    onClick={() => act("forward")}
                  >
                    {busy === "forward" ? (
                      "Forwarding…"
                    ) : (
                      <>
                        <Send size={14} /> Forward to Checker
                      </>
                    )}
                  </Button>
                ) : (
                  <Button
                    disabled={!!busy || !req || !!req.locked || req.locked_fields?.length > 0}
                    tip={req?.locked ? "Locked: it cannot be applied now." : req?.locked_fields?.length ? "It asks for a field that cannot be changed." : undefined}
                    onClick={() => setAsking("approve")}
                  >
                    <CheckCircle2 size={14} /> Approve
                  </Button>
                )}
              </>
            )}
          </span>
        </footer>
      </Modal>
      {(asking === "reject" || asking === "return") && (
        <PortalRemarkDialog
          kind={asking}
          title={asking === "reject" ? "Reject Change Request" : maker ? "Return to Customer" : "Return to Maker"}
          who={who}
          lead={
            asking === "reject"
              ? `Reject the change ${name} requested?`
              : maker
                ? `Return the change ${name} requested to the customer?`
                : "Return the change request to the maker?"
          }
          note={
            asking === "reject"
              ? "Rejection is final. The customer sees the change as Rejected on the portal; their saved details stay as they are."
              : maker
                ? "The customer sees your remark on the portal and may request the change again."
                : "The change request goes back to the maker's queue with your remark."
          }
          confirmLabel={asking === "reject" ? "Reject" : maker ? "Return to Customer" : "Return to Maker"}
          pending={busy === asking}
          error={error}
          onConfirm={async (remark) => (await act(asking, remark)) && setAsking("")}
          onClose={() => {
            setAsking("");
            setError("");
          }}
        />
      )}
      {asking === "approve" && (
        <PortalConfirmDialog
          title="Approve Change Request"
          who={who}
          lead={`Approve the change ${name} requested?`}
          note="The requested values replace the customer's saved details."
          confirmLabel="Approve"
          pendingLabel="Approving…"
          pending={busy === "approve"}
          error={error}
          onConfirm={async () => (await act("approve")) && setAsking("")}
          onClose={() => {
            setAsking("");
            setError("");
          }}
        />
      )}
    </>
  );
}
