/*
 * The checker's view of a drawdown (Loan & Drawdowns → Approval Queue), read-only and
 * drawn only from GET /api/sap/drawdowns: SAP's LasDrawdown row, its facility and partner
 * from SAP, its coded terms shown as their values. Reject and Approve send the same requestDecide { id,
 * decision, reason } the review form sent, on the LAS request SAP's SrNo belongs to;
 * Reject needs the checker's remarks, which the server already requires as its reason.
 * A row raised outside LAS has no request, so it can only be read here. The maker opens
 * the same view from the List of Drawdowns (its Drawdown Request ID link), read-only: no remarks
 * box and no decision. Both have its Drawdown Memo (DrawdownMemo.jsx), as the view's tools.
 */
import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "../../components/Badge.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { date } from "../../utils/format.js";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { unpadded } from "../../forms/workflowForms.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { CompanyCode } from "../../components/SapName.jsx";
import { FeeSummary } from "../../forms/FeeCharges.jsx";
import { DrawdownMemoButton } from "./DrawdownMemo.jsx";
import { flagFieldSoon } from "../../utils/fieldFocus.js";
import { DealDialog } from "./trm-deal/DealDialog.jsx";
import { FacilityLink } from "./trm-deal/FacilityLink.jsx";
import { applicationId } from "../../utils/display.js";

const DASH = "–";
// A value, or "–"; an SAP number without its ALPHA zeros (utils/sapNumber.js).
const shown = (v) => (v === undefined || v === null || v === "" ? DASH : alphaOut(v));
/* "2026-10-06" → "06/10/2026" (utils/format.js), "–" when there is none. */
const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(String(iso || "")) ? date(String(iso).slice(0, 10)) : DASH);
// A figure of 0 reads blank (human, 2026-11-03); none, the dash.
const money = (n, currency) => (n == null || Number.isNaN(Number(n)) ? DASH : Number(n) === 0 ? "" : fmtAmount(n, currency || "INR"));
const STATUS = {
  Pending: ["PENDING APPROVAL", "amber"],
  Approved: ["APPROVED", "green"],
  Rejected: ["REJECTED", "red"],
  Returned: ["RETURNED TO MAKER", "amber"],
  Reversed: ["RETURNED TO MAKER", "amber"],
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

/* The same parts as every detail view (modals/details/detailsGrid.jsx: a titled
   .detail-section holding a .details-grid of label / value pairs), so the checker's
   drawdown reads like the customer and sanction records (human, 2026-10-29). Unlike those,
   a missing value shows "–" rather than leaving its label out: the checker sees what the
   drawdown does not have yet (no Drawdown No before approval). */
const Item = ({ label, children }) => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
const Card = ({ title, children }) => (
  <section className="detail-section">
    <h3>{title}</h3>
    <dl className="details-grid">{children}</dl>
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
  // SAP's display of the drawdown's deal, opened from its Drawdown No.
  const [dealOpen, setDealOpen] = useState(false);
  const bp = d.businessPartner ? `${unpadded(d.businessPartner)} – ${d.bpName || DASH}` : DASH;
  // Only a checker decides; anyone else (the maker opening it from the List of Drawdowns) reads.
  const pending = canDecide && d.status === "Pending" && d.requestId;
  // The checker's remarks box while it can decide; otherwise the decision as made.
  const remarks = pending ? (
    <label className={"field dd-remarks" + (st.error ? " has-error" : "")} data-field={`dd-remarks-${d.id}`} data-size="full">
      <span>Checker Remarks</span>
      <textarea
        rows="3"
        value={st.remarks}
        aria-invalid={!!st.error || undefined}
        placeholder="Required to reject or push back"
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
    <Card title="Decision">
      <Item label="Checker Remarks">{shown(d.reason)}</Item>
    </Card>
  );
  return (
    <div className="dd-approval">
      {/* What the checker decides on, first and at a glance (human, 2026-10-29: no blank
          space): the amount, who draws it and what the facility still has. */}
      <dl className="dd-strip">
        <Item label="Drawdown Amount">{money(d.amount, d.currency)}</Item>
        <Item label="Currency">{shown(d.currency)}</Item>
        <Item label="Business Partner">{bp}</Item>
        <Item label="Available">{money(f.available, d.currency)}</Item>
      </dl>
      <div className="dd-cols">
        <div className="dd-col">
          <Card title="Drawdown">
            <Item label="Drawdown Request ID">{shown(d.srNo)}</Item>
            {/* The drawdown's TRM deal (Interest Rate Instrument), made on approval. */}
            <Item label="Drawdown No">
              {d.transactionNo ? (
                <button
                  type="button"
                  className="table-link"
                  aria-label={`Display SAP transaction ${d.transactionNo}`}
                  onClick={() => setDealOpen(true)}
                >
                  {shown(d.transactionNo)}
                </button>
              ) : (
                DASH
              )}
            </Item>
            <Item label="LAS request">{shown(d.requestId)}</Item>
            <Item label="Maker / Created by">{shown(d.maker)}</Item>
            <Item label="Submitted on">{dmy(d.createdOn)}</Item>
            {d.status !== "Pending" && d.checker && <Item label="Checker">{d.checker}</Item>}
          </Card>
          <Card title="Facility Summary">
            <Item label="Facility No">
              <FacilityLink number={d.sanctionNo} companyCode={d.companyCode} empty={DASH} />
            </Item>
            {d.proposalId && <Item label="LAS application">{applicationId(d.proposalId)}</Item>}
            <Item label="Limit">{money(f.limit, d.currency)}</Item>
            <Item label="Utilised">{money(f.utilised, d.currency)}</Item>
            <Item label="Facility Start">{dmy(f.startDate)}</Item>
            <Item label="Facility End">{dmy(f.endDate)}</Item>
          </Card>
        </div>
        <div className="dd-col">
          <Card title="Terms">
            <Item label="Company Code">
              <CompanyCode code={d.companyCode} fallback={DASH} />
            </Item>
            <Item label="Product Type">{d.productType ? `${d.productType}${productName ? ` – ${productName}` : ""}` : DASH}</Item>
            <Item label="Start Date">{dmy(d.startDate)}</Item>
            <Item label="End Date">{dmy(d.endDate)}</Item>
          </Card>
          <Card title="Interest Details">
            <Item label="Interest Category">{shown(d.interestCategory)}</Item>
            <Item label="Interest Rate">{d.rate == null ? DASH : Number(d.rate) === 0 ? "" : `${d.rate}%`}</Item>
            <Item label="Calculation Method">{shown(d.interestCalc)}</Item>
            <Item label="Interest Frequency">{shown(d.frequency)}</Item>
            <Item label="Month End">{shown(d.monthEnd)}</Item>
          </Card>
        </div>
      </div>
      {/* Fees & Charges and the remarks side by side (one column on a narrow screen); with no
          fee, the remarks take the full width. */}
      {d.fees?.length > 0 ? (
        <div className="dd-bottom">
          <section className="detail-section dd-fees">
            <h3>Fees &amp; Charges</h3>
            <div className="detail-section-body">
              <FeeSummary fees={d.fees} compact />
            </div>
          </section>
          {remarks}
        </div>
      ) : (
        remarks
      )}
      {dealOpen && (
        <DealDialog target={{ companyCode: d.companyCode, deal: d.transactionNo }} onClose={() => setDealOpen(false)} />
      )}
    </div>
  );
}

/* Reject and Approve: the existing requestDecide on the LAS request, through act(). */
function DrawdownDecision({ d }) {
  const { act, busy } = useWorkspace();
  const st = useRemarks(remarksOf(d.id));
  const [doing, setDoing] = useState("");
  const processing = useRef(false);
  const decide = (decision) => {
    // The remarks box is taken to (scrolled to, focused, flashed) when it is what is wrong.
    const toRemarks = () => flagFieldSoon(`dd-remarks-${d.id}`);
    if (decision !== "Approve" && !st.remarks.trim()) {
      // Approve needs no remark; Reject and Push Back do (human, 2026-10-26).
      st.set({
        error: `Enter the checker remarks to ${decision === "Reject" ? "reject" : "push back"} this drawdown: a remark is required, and the maker will see it.`,
      });
      return toRemarks();
    }
    if (processing.current) return;
    st.set({ error: "" });
    processing.current = true;
    setDoing(decision);
    act("requestDecide", { id: d.requestId, decision, reason: st.remarks.trim() })
      // SAP's or the server's refusal, under the remarks where the checker is looking, not
      // only at the top of the dialog.
      .catch((e) => {
        st.set({ error: `${decision === "Reject" ? "Not rejected" : decision === "Pushback" ? "Not pushed back" : "Not approved"}: ${e.message}` });
        toRemarks();
      })
      .finally(() => {
        processing.current = false;
        setDoing("");
      });
  };
  const label = (decision) =>
    doing === decision ? (
      <>
        <Loader label={decision === "Approve" ? "Approving" : decision === "Reject" ? "Rejecting" : "Pushing back"} />{" "}
        {decision === "Approve" ? "Approving…" : decision === "Reject" ? "Rejecting…" : "Pushing back…"}
      </>
    ) : (
      decision
    );
  return (
    <>
      <Button danger disabled={busy || !!doing} onClick={() => decide("Reject")}>
        {label("Reject")}
      </Button>
      <Button warning disabled={busy || !!doing} onClick={() => decide("Pushback")}>
        {label("Pushback")}
      </Button>
      <Button disabled={busy || !!doing} onClick={() => decide("Approve")}>
        {label("Approve")}
      </Button>
    </>
  );
}

/* requestDetail (modals/details/request.jsx) returns this for a drawdown record. */
export function drawdownApprovalDetail(workspace, d) {
  const [text, tone] = STATUS[d.status] || [String(d.status || "").toUpperCase(), "blue"];
  /* modal.readOnly (the Drawdown List report under Reports & audit): read-only for a checker
     too, no remarks box and no decision; its modal.view has ModalHost leave out the actions. */
  const decides = !!workspace.checker && !workspace.modal?.readOnly;
  return {
    title: decides ? "Drawdown Approval" : "Drawdown",
    sub: (
      <span className="dd-head">
        {d.srNo ? `Drawdown Request ID ${alphaOut(d.srNo)}` : d.requestId} <Badge tone={tone}>{text}</Badge>
      </span>
    ),
    body: <DrawdownApprovalBody d={d} canDecide={decides} />,
    // The Drawdown Memo, maker and checker, at every status (human, 2026-10-15).
    tools: <DrawdownMemoButton d={d} />,
    actions: workspace.checker
      ? d.status === "Pending" && d.requestId && <DrawdownDecision d={d} />
      : // The maker's correction of a reversed drawdown (LoanDrawdownsMaker.jsx onEdit).
        workspace.modal?.onEdit && <Button onClick={workspace.modal.onEdit}>Edit &amp; Resubmit</Button>,
  };
}
