/*
 * Drawdowns customers requested on the Customer Onboarding portal (human, 2026-11-16): SAP's
 * LasDrawdown rows like any other, their workflow kept by LAS (GET /api/portal/drawdown-origins,
 * server/integrations/portal-drawdowns.mjs). Customer → maker (verifies) → checker (approves):
 *
 *   the List of Drawdowns   a Portal badge and the stage beside the request's source
 *   the drawdown's view     "Requested through Portal", the round and the remark history
 *   the maker               Verify & forward to checker (straight, with the interest terms and Fee/Charge saved in
 *                           the maker's Edit, human 2026-11-20; the customer never enters them), Return to customer (remark required), Reject
 *   the checker             Approve / Reject / Pushback only once the maker has forwarded it
 *                           (the server refuses it too: integrations/portal-drawdown-guard.mjs)
 */
import React, { useEffect, useState } from "react";
import { actOnPortalDrawdown, getPortalDrawdownOrigins } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { details } from "../../modals/details/detailsGrid.jsx";
import { localDate } from "../../utils/format.js";
import { alphaOut } from "../../utils/sapNumber.js";
import { PORTAL_STAGE_LABELS, PORTAL_STAGES, portalDrawdownHold } from "../../utils/portalDrawdowns.js";
import { CALC_METHODS } from "./drawdownCodes.js";

/* { "<companyCode>/<SrNo>": record }, read once and shared by every screen showing it; {} when unreadable. */
let cache = null;
const listeners = new Set();
export function refreshPortalDrawdowns() {
  cache = getPortalDrawdownOrigins()
    .then((r) => r?.drawdowns || {})
    .catch(() => ({})); // Without it the drawdowns still show, only without their portal source.
  cache.then((v) => listeners.forEach((f) => f(v)));
  return cache;
}
export function usePortalDrawdowns() {
  const [origins, setOrigins] = useState({});
  useEffect(() => {
    listeners.add(setOrigins);
    (cache || refreshPortalDrawdowns()).then(setOrigins);
    return () => listeners.delete(setOrigins);
  }, []);
  return origins;
}
/* The record of a drawdown (an API record or a List row: id "<companyCode>/<SrNo>"), or undefined. */
export const portalRecordOf = (origins, d) => (d ? origins[d.id] || origins[d.requestId] : undefined);

/* Where a portal request is, as the maker's list says it: its stage while SAP has not decided it. */
export function portalStageLabel(rec, status) {
  if (!rec || ["Approved", "Rejected"].includes(status)) return "";
  if (rec.stage === PORTAL_STAGES.returned) return PORTAL_STAGE_LABELS.returned;
  // Pushed back by the checker: with LAS's maker (their Edit & Resubmit), the portal stage unchanged.
  if (status === "Reversed") return "";
  return PORTAL_STAGE_LABELS[rec.stage] || "";
}
export const PortalBadge = () => <Badge tone="blue">Portal</Badge>;

const when = (iso) => {
  const d = new Date(iso);
  return iso && !Number.isNaN(d.getTime()) ? localDate(d, true) : iso || "";
};
const ACTION_LABELS = { submit: "Submitted by the customer", resubmit: "Corrected and resubmitted by the customer", forward: "Verified and forwarded to the checker", return: "Returned to the customer", reject: "Rejected by the maker" };

/* The drawdown's portal section: shown only for a portal request. */
export function PortalDrawdownSection({ d }) {
  const rec = portalRecordOf(usePortalDrawdowns(), d);
  if (!rec) return null;
  const stage = portalStageLabel(rec, d.status);
  return (
    <section className="portal-drawdown" aria-label="Requested through Portal">
      <p>
        <PortalBadge /> <strong>Requested through Portal</strong>
        {stage && <> · {stage}</>}
      </p>
      {details(
        [
          ["Portal customer", rec.portalId],
          ["Submitted", when(rec.submittedAt)],
          ["Round", String(rec.round || 1)],
        ],
        "Portal request",
      )}
      {!!rec.history?.length && (
        <table className="prv-table" aria-label="Remark history">
          <thead>
            <tr>
              <th>When</th>
              <th>Round</th>
              <th>What</th>
              <th>By</th>
              <th>Remark</th>
            </tr>
          </thead>
          <tbody>
            {rec.history.map((h, i) => (
              <tr key={i}>
                <td>{when(h.at)}</td>
                <td>{h.round}</td>
                <td>{ACTION_LABELS[h.action] || h.action}</td>
                <td>{String(h.by || "").startsWith("portal:") ? "Customer" : h.by}</td>
                <td>{h.remark || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/* The maker's actions on a portal request still with them (pending in SAP). */
export function PortalMakerActions({ d }) {
  const { reload, setModal, setNotice } = useWorkspace();
  const rec = portalRecordOf(usePortalDrawdowns(), d);
  const [asking, setAsking] = useState(null); // "return" | "reject" while its pop-up is open
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!rec || rec.stage !== PORTAL_STAGES.maker || d.status !== "Pending") return null;
  const record = d.srNo ? `drawdown ${alphaOut(d.srNo)}` : "drawdown";
  const send = async (action, remark = "", fees, terms = {}) => {
    setBusy(true);
    setError("");
    try {
      const r = await actOnPortalDrawdown(d.id, { action, remark, fees, ...terms });
      await refreshPortalDrawdowns();
      setModal(null);
      setNotice(r.message);
      await reload();
    } finally {
      setBusy(false);
    }
  };
  /* No pop-up: the maker's Edit already holds the interest terms and the Fee/Charge (human, 2026-11-20), so Verify &
     forward sends the drawdown as saved. The server still requires the rate, and refuses a second Fee/Charge. */
  const forward = async () => {
    /* The interest terms as the drawdown holds them: the row the maker opens carries them at the top (d.rate, d.interestCalc,
       what its Interest Details card shows); a workspace request carries them under `terms`. Reading only `terms` sent no
       rate for the opened row, so the server refused a rate the screen was showing (human, 2026-11-21). */
    const rate = d.rate ?? d.terms?.rate;
    const calc = d.interestCalc ?? d.terms?.interestCalc;
    const interestCalc = CALC_METHODS.find((o) => o.label === calc || o.value === calc)?.value || CALC_METHODS[0].value;
    try {
      await send("forward", "", [], { rate, interestCalc });
    } catch (e) {
      setError(`${e.message}${Number(rate) > 0 ? "" : " Set it with Edit first."}`);
    }
  };
  return (
    <>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      <Button danger disabled={busy} onClick={() => setAsking("reject")}>
        Reject
      </Button>
      <Button warning disabled={busy} onClick={() => setAsking("return")}>
        Return to customer
      </Button>
      <Button disabled={busy} onClick={forward}>
        Verify &amp; forward to checker
      </Button>
      {(asking === "return" || asking === "reject") && (
        <RemarksDialog
          kind={asking === "reject" ? "reject" : "pushback"}
          title={asking === "reject" ? "Reject" : "Return to customer"}
          record={record}
          label={asking === "reject" ? "Rejection reason" : "Remark for the customer"}
          maxLength={255}
          onSubmit={(remark) => send(asking, remark)}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}

/* The checker's decision, only once the maker has forwarded a portal request. */
export function PortalCheckerGate({ d, children }) {
  const held = portalDrawdownHold(portalRecordOf(usePortalDrawdowns(), d), "requestDecide");
  return held ? <p className="muted">{held}</p> : children;
}
