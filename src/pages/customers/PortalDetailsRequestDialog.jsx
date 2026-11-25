/*
 * One details update a customer asked for on the Customer Onboarding portal (Demat or Bank details), in the shared
 * preview dialog as PortalChangeRequestDialog.jsx. Its actions are here, not in the list (2026-11-23), by role:
 *  - maker (Requested):  Forward to Checker, Send Back to Customer (remark), Decline (remark);
 *  - checker (Forwarded): Approve (saves the details to SAP), Send Back to Maker (remark), Decline (remark).
 * The steps go to POST /api/portal/details-requests/{id}/action (server/integrations/portal-details-requests.mjs).
 */
import React, { useState } from "react";
import { StatusBadge as DetailsBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { section } from "../../modals/details/detailsGrid.jsx";
import { Tabs } from "../../components/Tabs.jsx";
import { actOnPortalDetailsRequest } from "../../api/endpoints.js";
import { READINESS } from "../../../server/services/customer-readiness-rules.mjs";
import { stamp } from "../applications/PortalLoanApplicationDialog.jsx";
import "../../styles/portalReview.css";

export const STATUS_TONE = { Requested: "blue", Forwarded: "amber", Returned: "amber", Applied: "green", Declined: "red" };
export const kindText = (kind) => READINESS[kind]?.title || kind;
/* [{ label, value }] in the order the record asks for them. */
export const fieldsOf = (r) =>
  (READINESS[r.kind]?.fields || []).filter((f) => r.values?.[f.key]).map((f) => ({ label: f.label, value: r.values[f.key], mono: f.mono }));
export const valuesText = (r) => fieldsOf(r).map((f) => `${f.label}: ${f.value}`).join(", ");
/* The role this user acts as on a details update: the maker while Requested, the checker while Forwarded, else none. */
export const detailsRoleOf = (d, { maker, checker }) => (d?.status === "Requested" && maker ? "maker" : d?.status === "Forwarded" && checker ? "checker" : null);

/* `request`: the raw details update; `name`: the customer's name as the list shows it; `role`: see detailsRoleOf. */
export function PortalDetailsRequestDialog({ request: d, name, role, onDone, onClose }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState("details");
  const [asking, setAsking] = useState(""); // "decline" | "send_back"
  const forward = d.status === "Requested";
  const maker = role === "maker";
  const fields = fieldsOf(d);

  // One step: the server's refusal throws, so the remark dialogs can show it themselves.
  async function run(action, remark) {
    await actOnPortalDetailsRequest(d.id, { action, remark });
    const message = {
      forward: `The ${kindText(d.kind).toLowerCase()} update of ${name} was forwarded to the checker.`,
      approve: `The ${kindText(d.kind).toLowerCase()} of ${name} were saved to the customer's record in SAP.`,
      send_back: d.status === "Forwarded" ? `The update of ${name} was sent back to the maker.` : `The update of ${name} was sent back to the customer.`,
      decline: `The update of ${name} was declined; the customer sees the reason.`,
    }[action];
    onDone(message);
  }
  async function act(action) {
    setBusy(action);
    setError("");
    try {
      await run(action);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <Modal
        title={name}
        subtitle={
          <span className="record-sub">
            {d.partner && <span className="record-sub-text">Customer No. {d.partner}</span>}
            <DetailsBadge tone={STATUS_TONE[d.status]}>{d.status}</DetailsBadge>
          </span>
        }
        wide="preview" className="cr-pop"
        art="onboarding"
        onClose={() => !asking && !busy && onClose()}
      >
        <div className="modal-body record-body">
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <Tabs sub items={[["details", "Details"], ["history", "History"]]} active={tab} onSelect={setTab} />
          {tab === "details" && section(
            "Requested Changes",
            fields.length === 0 ? (
              <p className="muted">No details listed.</p>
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
                    {fields.map((f) => (
                      <tr key={f.label} className="changed">
                        <td>{f.label}</td>
                        {/* Only the fields the record is empty for are asked (portal-details-requests.mjs): none is held now. */}
                        <td className="empty">Not on record</td>
                        <td className="requested">{String(f.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ),
          )}
          {tab === "history" && <HistoryTimeline history={d.history} />}
        </div>
        <footer className="modal-foot pd-foot">
          <Button secondary onClick={() => !asking && !busy && onClose()}>
            Close
          </Button>
          <div className="button-row">
            {role && (
              <>
                <Button secondary danger disabled={!!busy} onClick={() => setAsking("decline")}>
                  Decline
                </Button>
                <Button warning disabled={!!busy} onClick={() => setAsking("send_back")}>
                  {forward ? "Send back to customer" : "Send back to maker"}
                </Button>
                {forward ? (
                  <Button loading={busy === "forward"} disabled={!!busy} onClick={() => act("forward")}>
                    {busy === "forward" ? "Forwarding…" : "Forward to Checker"}
                  </Button>
                ) : (
                  <Button loading={busy === "approve"} disabled={!!busy} onClick={() => act("approve")}>
                    Approve
                  </Button>
                )}
              </>
            )}
          </div>
        </footer>
      </Modal>
      {asking === "send_back" && (
        <RemarksDialog
          kind="pushback"
          title={d.status === "Forwarded" ? "Send back to maker" : "Send back to customer"}
          record={`the ${kindText(d.kind).toLowerCase()} update of ${name}`}
          label={d.status === "Forwarded" ? "Reason (the maker sees it)" : "Reason (the customer sees it)"}
          onClose={() => setAsking("")}
          onSubmit={(remark) => run("send_back", remark)}
        />
      )}
      {asking === "decline" && (
        <RemarksDialog
          kind="reject"
          title="Decline"
          record={`the ${kindText(d.kind).toLowerCase()} update of ${name}`}
          label="Reason for declining (the customer sees it)"
          onClose={() => setAsking("")}
          onSubmit={(remark) => run("decline", remark)}
        />
      )}
    </>
  );
}

/* The history as a timeline: each step with who did it and when, and what it changed where SAP kept both values. */
const historyValue = (v) => (v == null || v === "" ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
function HistoryTimeline({ history }) {
  return section(
    "History",
    !history?.length ? (
      <p className="muted">No history yet.</p>
    ) : (
      <ol className="dd-timeline" aria-label="History">
        {history.map((h, i) => {
          const from = historyValue(h.before_value);
          const to = historyValue(h.after_value);
          // The entry's full time (date, hour, minute, second) and who did it, as LAS keeps them (at, by).
          const when = h.at || h.created_at;
          const who = [h.by || h.actor, when ? stamp(when) : ""].filter(Boolean).join(" · ");
          return (
            <li key={`${h.created_at}-${i}`}>
              <span className="dd-dot" aria-hidden="true" />
              <div>
                <b>{h.action}</b>
                {who && <small>{who}</small>}
                {(from || to) && (
                  <small>
                    {from || "—"} → {to || "—"}
                  </small>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    ),
  );
}
