/*
 * The checker's view of a drawdown request (Loan & Drawdowns → Approval Queue), read-only:
 * who raised it and when, the facility it draws on, and the drawdown's details in cards.
 * Reject and Approve send the same requestDecide { id, decision, reason } the review form
 * sends; Reject needs the checker's remarks, which the server already requires as its
 * reason. requestDetail (modals/details/request.jsx) returns this for Drawdown requests.
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { unpadded } from "../../forms/workflowForms.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";

const DASH = "–";
const shown = (v) => (v === undefined || v === null || v === "" ? DASH : v);
/* "2026-10-06" → "06 Oct 2026". */
const dmy = (iso) => {
  const t = Date.parse(String(iso || "").slice(0, 10) + "T00:00:00Z");
  return Number.isNaN(t)
    ? DASH
    : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(t);
};
const money = (n, currency) => (n == null || Number.isNaN(Number(n)) ? DASH : fmtAmount(n, currency));
const STATUS = {
  Pending: ["PENDING APPROVAL", "amber"],
  Approved: ["APPROVED", "green"],
  Rejected: ["REJECTED", "red"],
};

/* The remarks the body's text area holds and the footer's Reject reads, per request. */
const stores = new Map();
function remarksOf(id) {
  let st = stores.get(id);
  if (!st) {
    const subs = new Set();
    st = {
      remarks: "",
      error: "",
      snapshot: "",
      set(patch) {
        Object.assign(st, patch);
        st.snapshot = `${st.remarks}\u0000${st.error}`;
        subs.forEach((f) => f());
      },
      subscribe(f) {
        subs.add(f);
        return () => subs.delete(f);
      },
    };
    stores.set(id, st);
  }
  return st;
}
const useRemarks = (st) => {
  useSyncExternalStore(st.subscribe, () => st.snapshot);
  return st;
};

const Item = ({ label, children }) => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
const Card = ({ title, children }) => (
  <section className="dd-card">
    <h3>{title}</h3>
    <dl className="dd-grid">{children}</dl>
  </section>
);

function DrawdownApprovalBody({ r }) {
  const { data, customer } = useWorkspace();
  const p = data.proposals.find((x) => x.id === r.proposalId);
  const t = r.terms || {};
  const currency = p?.currency || "INR";
  const st = useRemarks(remarksOf(r.id));
  // The product type's description, from SAP's list (cached); the code alone until then.
  const [productName, setProductName] = useState("");
  useEffect(() => {
    if (!t.productType) return;
    loadProductTypes().then(
      (list) => setProductName(list.find((x) => x.value === t.productType)?.description || ""),
      () => {},
    );
  }, [t.productType]);
  useEffect(() => () => stores.delete(r.id), [r.id]);
  const c = customer(p?.customerId);
  const bp = p?.partner
    ? `${unpadded(p.partner)} – ${p.partnerDesc || c?.name || DASH}`
    : c
      ? `${c.customerCode || c.id} – ${c.name}`
      : DASH;
  // Drawable before this request: LAS's drawing power is already net of it while pending.
  const power = data.drawingPower?.[r.proposalId];
  const available = power == null ? null : power + (r.status === "Pending" ? r.amount : 0);
  const pending = r.status === "Pending";
  return (
    <div className="dd-approval">
      <dl className="dd-strip">
        <Item label="Maker / Created by">{shown(r.createdBy)}</Item>
        <Item label="Submitted on">{dmy(r.createdAt)}</Item>
        {!pending && <Item label="Checker">{shown(r.approvedBy)}</Item>}
      </dl>

      <section className="dd-card">
        <h3>Facility Summary</h3>
        <dl className="dd-grid">
          <Item label="Facility No">{shown(p?.sanctionNo || p?.id)}</Item>
          <Item label="BP – BP Name">{bp}</Item>
          <Item label="Currency">
            <span className="ld-pill blue">{currency}</span>
          </Item>
          <Item label="Limit">{money(p?.sanction, currency)}</Item>
          <Item label="Utilised">{money(data.valuations?.[r.proposalId]?.outstanding, currency)}</Item>
          <Item label="Available">{money(available, currency)}</Item>
          <Item label="Facility Start">{dmy(p?.startDate)}</Item>
          <Item label="Facility End">{dmy(p?.endDate)}</Item>
        </dl>
      </section>

      <Card title="Transaction Details">
        <Item label="Company Code">{shown(p?.companyCode)}</Item>
        <Item label="Business Partner">{bp}</Item>
        <Item label="Product Type">{t.productType ? `${t.productType}${productName ? ` – ${productName}` : ""}` : DASH}</Item>
      </Card>
      <Card title="Amount and Term">
        <Item label="Start Date">{dmy(t.startDate)}</Item>
        <Item label="End Date">{dmy(t.endDate)}</Item>
        <Item label="Drawdown Amount">{money(r.amount, currency)}</Item>
        <Item label="Currency">{currency}</Item>
      </Card>
      <Card title="Interest Details">
        <Item label="Interest Category">{shown(t.interestCategory)}</Item>
        <Item label="Interest Rate">{t.rate == null ? DASH : `${t.rate}%`}</Item>
        <Item label="Calculation Method">{shown(t.interestCalc)}</Item>
        <Item label="Interest Frequency">{shown(t.frequency)}</Item>
      </Card>

      {pending ? (
        <label className="dd-remarks">
          <span>Checker Remarks</span>
          <textarea
            rows="3"
            value={st.remarks}
            aria-invalid={!!st.error || undefined}
            placeholder="Required to reject"
            onChange={(e) => st.set({ remarks: e.target.value, error: "" })}
          />
          {st.error && (
            <small className="ld-err" role="alert">
              {st.error}
            </small>
          )}
        </label>
      ) : (
        <dl className="dd-strip">
          <Item label="Checker Remarks">{shown(r.reason)}</Item>
        </dl>
      )}
    </div>
  );
}

/* Reject and Approve: the existing requestDecide, through the app's own act(). */
function DrawdownDecision({ r }) {
  const { act, busy } = useWorkspace();
  const st = useRemarks(remarksOf(r.id));
  const [doing, setDoing] = useState("");
  const decide = (decision) => {
    if (decision === "Reject" && !st.remarks.trim())
      return st.set({ error: "Enter the checker remarks to reject this drawdown." });
    setDoing(decision);
    act("requestDecide", { id: r.id, decision, reason: st.remarks.trim() })
      .catch(() => {})
      .finally(() => setDoing(""));
  };
  const label = (decision) =>
    doing === decision ? (
      <>
        <Loader label={decision === "Approve" ? "Approving" : "Rejecting"} /> {decision === "Approve" ? "Approving…" : "Rejecting…"}
      </>
    ) : (
      decision
    );
  return (
    <>
      <Button danger disabled={busy} onClick={() => decide("Reject")}>
        {label("Reject")}
      </Button>
      <Button disabled={busy} onClick={() => decide("Approve")}>
        {label("Approve")}
      </Button>
    </>
  );
}

export function drawdownApprovalDetail(workspace, r) {
  const [text, tone] = STATUS[r.status] || [String(r.status || "").toUpperCase(), "blue"];
  return {
    title: "Drawdown Approval",
    sub: (
      <span className="dd-head">
        {r.id} <span className={"ld-pill " + tone}>{text}</span>
      </span>
    ),
    body: <DrawdownApprovalBody r={r} />,
    actions: workspace.checker && r.status === "Pending" && <DrawdownDecision r={r} />,
  };
}
