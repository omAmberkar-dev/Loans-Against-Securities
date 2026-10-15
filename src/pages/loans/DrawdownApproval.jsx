/*
 * The checker's view of a drawdown (Loan & Drawdowns → Approval Queue), read-only and
 * drawn only from GET /api/sap/drawdowns: SAP's LasDrawdown row, its facility and partner
 * from SAP, its coded terms shown as their values. Reject and Approve send the same requestDecide { id,
 * decision, reason } the review form sent, on the LAS request SAP's SrNo belongs to;
 * Reject needs the checker's remarks, which the server already requires as its reason.
 * A row raised outside LAS has no request, so it can only be read here. The maker opens
 * the same view from the List of Drawdowns (its Drawdown Request ID link), read-only: no remarks
 * box and no decision.
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { unpadded } from "../../forms/workflowForms.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { CompanyCode } from "../../components/SapName.jsx";
import { FeeSummary } from "../../forms/FeeCharges.jsx";

const DASH = "–";
const shown = (v) => (v === undefined || v === null || v === "" ? DASH : v);
/* "2026-10-06" → "06 Oct 2026". */
const dmy = (iso) => {
  const t = Date.parse(String(iso || "").slice(0, 10) + "T00:00:00Z");
  return Number.isNaN(t)
    ? DASH
    : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(t);
};
const money = (n, currency) => (n == null || Number.isNaN(Number(n)) ? DASH : fmtAmount(n, currency || "INR"));
const STATUS = {
  Pending: ["PENDING APPROVAL", "amber"],
  Approved: ["APPROVED", "green"],
  Rejected: ["REJECTED", "red"],
  "Not in LAS": ["NOT IN LAS", "blue"],
};

/* The remarks the body's text area holds and the footer's Reject reads, per drawdown. */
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

function DrawdownApprovalBody({ d, canDecide }) {
  const st = useRemarks(remarksOf(d.id));
  const f = d.facility || {};
  // The product type's description, from SAP's product type list (cached).
  const [productName, setProductName] = useState("");
  useEffect(() => {
    if (!d.productType) return;
    loadProductTypes().then(
      (list) => setProductName(list.find((x) => x.value === d.productType)?.description || ""),
      () => {},
    );
  }, [d.productType]);
  useEffect(() => () => stores.delete(d.id), [d.id]);
  const bp = d.businessPartner ? `${unpadded(d.businessPartner)} – ${d.bpName || DASH}` : DASH;
  // Only a checker decides; anyone else (the maker opening it from the List of Drawdowns) reads.
  const pending = canDecide && d.status === "Pending" && d.requestId;
  return (
    <div className="dd-approval">
      <dl className="dd-strip">
        <Item label="Maker / Created by">{shown(d.maker)}</Item>
        <Item label="Submitted on">{dmy(d.createdOn)}</Item>
        <Item label="Drawdown Request ID">{shown(d.srNo)}</Item>
        <Item label="LAS request">{shown(d.requestId)}</Item>
        {/* The drawdown's TRM deal (Interest Rate Instrument), made on approval. */}
        <Item label="Drawdown No">{shown(d.transactionNo)}</Item>
        {d.status !== "Pending" && d.checker && <Item label="Checker">{d.checker}</Item>}
      </dl>

      <section className="dd-card">
        <h3>Facility Summary</h3>
        <dl className="dd-grid">
          <Item label="Facility No">{shown(d.sanctionNo)}</Item>
          {d.proposalId && <Item label="LAS application">{d.proposalId}</Item>}
          <Item label="BP – BP Name">{bp}</Item>
          <Item label="Currency">{d.currency ? <span className="ld-pill blue">{d.currency}</span> : DASH}</Item>
          <Item label="Limit">{money(f.limit, d.currency)}</Item>
          <Item label="Utilised">{money(f.utilised, d.currency)}</Item>
          <Item label="Available">{money(f.available, d.currency)}</Item>
          <Item label="Facility Start">{dmy(f.startDate)}</Item>
          <Item label="Facility End">{dmy(f.endDate)}</Item>
        </dl>
      </section>

      <Card title="Transaction Details">
        <Item label="Company Code">
          <CompanyCode code={d.companyCode} fallback={DASH} />
        </Item>
        <Item label="Business Partner">{bp}</Item>
        <Item label="Product Type">{d.productType ? `${d.productType}${productName ? ` – ${productName}` : ""}` : DASH}</Item>
      </Card>
      <Card title="Amount and Term">
        <Item label="Start Date">{dmy(d.startDate)}</Item>
        <Item label="End Date">{dmy(d.endDate)}</Item>
        <Item label="Drawdown Amount">{money(d.amount, d.currency)}</Item>
        <Item label="Currency">{shown(d.currency)}</Item>
      </Card>
      <Card title="Interest Details">
        <Item label="Interest Category">{shown(d.interestCategory)}</Item>
        <Item label="Month End">{shown(d.monthEnd)}</Item>
        <Item label="Interest Rate">{d.rate == null ? DASH : `${d.rate}%`}</Item>
        <Item label="Calculation Method">{shown(d.interestCalc)}</Item>
        <Item label="Interest Frequency">{shown(d.frequency)}</Item>
      </Card>
      {d.fees?.length > 0 && (
        <section className="dd-card">
          <h3>Fees &amp; Charges</h3>
          <FeeSummary fees={d.fees} />
        </section>
      )}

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
      ) : canDecide && !d.requestId ? (
        <p className="ld-err">Raised outside LAS: this drawdown has no LAS request, so it cannot be approved or rejected here.</p>
      ) : (
        <dl className="dd-strip">
          <Item label="Checker Remarks">{shown(d.reason)}</Item>
        </dl>
      )}
    </div>
  );
}

/* Reject and Approve: the existing requestDecide on the LAS request, through act(). */
function DrawdownDecision({ d }) {
  const { act, busy } = useWorkspace();
  const st = useRemarks(remarksOf(d.id));
  const [doing, setDoing] = useState("");
  const decide = (decision) => {
    if (decision === "Reject" && !st.remarks.trim())
      return st.set({ error: "Enter the checker remarks to reject this drawdown." });
    setDoing(decision);
    act("requestDecide", { id: d.requestId, decision, reason: st.remarks.trim() })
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

/* requestDetail (modals/details/request.jsx) returns this for a drawdown record. */
export function drawdownApprovalDetail(workspace, d) {
  const [text, tone] = STATUS[d.status] || [String(d.status || "").toUpperCase(), "blue"];
  return {
    title: workspace.checker ? "Drawdown Approval" : "Drawdown",
    sub: (
      <span className="dd-head">
        {d.srNo ? `Drawdown Request ID ${d.srNo}` : d.requestId} <span className={"ld-pill " + tone}>{text}</span>
      </span>
    ),
    body: <DrawdownApprovalBody d={d} canDecide={!!workspace.checker} />,
    actions: workspace.checker && d.status === "Pending" && d.requestId && <DrawdownDecision d={d} />,
  };
}
