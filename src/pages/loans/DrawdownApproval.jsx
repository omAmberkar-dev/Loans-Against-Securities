/*
 * The checker's view of a drawdown (Loan & Drawdowns → Approval Queue), read-only and
 * drawn only from GET /api/sap/drawdowns: SAP's LasDrawdown row, its facility and partner
 * from SAP, its coded terms shown as their values. Reject and Approve send the same requestDecide { id,
 * decision, reason } the review form sent, on the LAS request SAP's SrNo belongs to;
 * Reject and Pushback ask for the checker's remarks in their own pop-up (the server requires
 * them as its reason); the view itself has two sub-tabs, Drawdown Details and Fees & Charges.
 * A row raised outside LAS has no request, so it can only be read here. The maker opens
 * the same view from the List of Drawdowns (its Drawdown Request ID link), read-only: no
 * decision. Both have its Drawdown Memo (DrawdownMemo.jsx), as the view's tools.
 */
import { heading } from "../../modals/details/detailsGrid.jsx";
import { PushbackLog } from "../../components/PushbackLog.jsx";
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
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { ApprovalTabs } from "../../components/ApprovalTabs.jsx";
import { DealDialog } from "./trm-deal/DealDialog.jsx";
import { FacilityLink } from "./trm-deal/FacilityLink.jsx";
import { applicationId } from "../../utils/display.js";
import { REPAYMENT } from "../../utils/repaymentSchedule.js";
import { repaymentTypeName } from "./drawdownCodes.js";
import { PortalCheckerGate, PortalDrawdownSection, PortalMakerActions, portalRecordOf, usePortalDrawdowns } from "./PortalDrawdown.jsx";
import { requestDrawdownEdit } from "./drawdownEdit.js";
import { PORTAL_STAGES, portalDrawdownHold } from "../../utils/portalDrawdowns.js";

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

/* An Approve refused by SAP or the server, per drawdown: the footer's Approve sets it, the body
   shows it at the top, where the checker is looking. Reject and Pushback show theirs in their
   own remarks pop-up (components/RemarksDialog.jsx). */
const stores = new Map();
function decisionOf(id) {
  let st = stores.get(id);
  if (!st) {
    const subs = new Set();
    st = {
      error: "",
      set(patch) {
        Object.assign(st, patch);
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
const useDecision = (st) => {
  useSyncExternalStore(st.subscribe, () => st.error);
  return st;
};

/* The same parts as every detail view (modals/details/detailsGrid.jsx: a titled
   .detail-section holding a .details-grid of label / value pairs), so the checker's
   drawdown reads like the customer and sanction records (human, 2026-10-29). Unlike those,
   a missing value shows "–" rather than leaving its label out: the checker sees what the
   drawdown does not have yet (no Drawdown No before approval). */
const Item = ({ label, children }) => (
  <div className={label === "Company Code" ? "detail-field-wide" : undefined}>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
const Card = ({ title, children }) => (
  <section className="detail-section">
    <h3>{heading(title)}</h3>
    <dl className="details-grid">{children}</dl>
  </section>
);

function DrawdownApprovalBody({ d, canDecide, checker, live }) {
  const st = useDecision(decisionOf(d.id));
  // A portal request gets its own sub-tab, Portal Request (PortalRequestTab); any other drawdown has none.
  const portalRec = portalRecordOf(usePortalDrawdowns(), d);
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
  const fees = d.fees || [];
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
      {st.error && (
        <p className="dd-error" role="alert">
          {st.error}
        </p>
      )}
      {canDecide && !d.requestId && (
        <p className="ld-err">Raised outside LAS: this drawdown has no LAS request, so it cannot be approved or rejected here.</p>
      )}
      {/* Two sub-tabs, as every approval pop-up (components/ApprovalTabs.jsx; human, 2026-11-05):
          Drawdown Details first, Fees & Charges second; no remarks box in the body (Reject and
          Pushback ask for theirs). */}
      <ApprovalTabs
        label="Drawdown Details"
        extra={portalRec ? { title: "History", content: <PortalRequestTab d={d} checker={checker} live={live} /> } : undefined}
        /* No Principal Repayment Schedule tab, for the maker or the checker (human, 2026-11-19):
           just Drawdown Details and Fees & Charges. */
        details={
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
              <Item label="Principal Repayment Type">{shown(repaymentTypeName(d.repaymentType))}</Item>
              {[REPAYMENT.installment, REPAYMENT.emi].includes(d.repaymentType) && (
                <Item label="Principal Repayment Frequency">{shown(d.repaymentFreq)}</Item>
              )}
            </Card>
            <Card title="Interest Details">
              <Item label="Interest Category">{shown(d.interestCategory)}</Item>
              <Item label="Interest Rate">{d.rate == null ? DASH : Number(d.rate) === 0 ? "" : `${d.rate}%`}</Item>
              <Item label="Calculation Method">{shown(d.interestCalc)}</Item>
              <Item label="Interest Frequency">{shown(d.frequency)}</Item>
              <Item label="Month End">{shown(d.monthEnd)}</Item>
            </Card>
            {/* A decided drawdown: the checker's remarks as given. */}
            {d.status !== "Pending" && (
              <Card title="Decision">
                <Item label="Checker Remarks">{shown(d.reason)}</Item>
              </Card>
            )}
          </div>
        </div>
        }
        fees={
        <section className="detail-section dd-fees">
          <h3>{heading("Fees & Charges")}</h3>
          <div className="detail-section-body">
            {fees.length ? (
              <FeeSummary fees={fees} compact highlightTotals defaultDate={d.startDate} />
            ) : (
              <p className="panel-note">No fees or charges on this drawdown.</p>
            )}
          </div>
        </section>
        }
      />
      {dealOpen && (
        <DealDialog target={{ companyCode: d.companyCode, deal: d.transactionNo }} onClose={() => setDealOpen(false)} />
      )}
    </div>
  );
}

/* What the maker entered on a drawdown, as the read-only boxes of the Pushback's field marking (RemarksDialog `fields`). */
const drawdownFields = (d) =>
  [
    ["Drawdown", "Drawdown Amount", d.amount == null ? "" : `${money(d.amount, d.currency)}`],
    ["Drawdown", "Product Type", d.productType],
    ["Terms", "Start Date", dmy(d.startDate)],
    ["Terms", "End Date", dmy(d.endDate)],
    ["Terms", "Principal Repayment Type", repaymentTypeName(d.repaymentType)],
    ["Terms", "Principal Repayment Frequency", d.repaymentFreq],
    ["Interest", "Interest Category", d.interestCategory],
    ["Interest", "Interest Rate", d.rate == null ? "" : `${d.rate}%`],
    ["Interest", "Calculation Method", d.interestCalc],
    ["Interest", "Interest Frequency", d.frequency],
    ["Interest", "Month End", d.monthEnd],
  ].map(([group, label, text]) => ({ key: label, group, label, text: String(text ?? "") }));

/* Reject, Pushback and Approve: the existing requestDecide on the LAS request, through act().
   Approve needs no remarks; Reject and Pushback open the remarks pop-up and send from there
   (human, 2026-10-26: a remark is required for those, and the maker sees it). */
function DrawdownDecision({ d }) {
  const { act, busy } = useWorkspace();
  const st = useDecision(decisionOf(d.id));
  const [doing, setDoing] = useState("");
  const [asking, setAsking] = useState(null); // "reject" | "pushback" while its pop-up is open
  const processing = useRef(false);
  /* One decision at a time; resolves when done, rejects with the reason it was refused. */
  const send = async (decision, reason = "") => {
    if (processing.current) throw new Error("A decision is already being sent.");
    processing.current = true;
    setDoing(decision);
    try {
      await act("requestDecide", { id: d.requestId, decision, reason });
    } finally {
      processing.current = false;
      setDoing("");
    }
  };
  const approve = () => {
    st.set({ error: "" });
    send("Approve").catch((e) => st.set({ error: `Not approved: ${e.message}` }));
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
  const record = d.srNo ? `drawdown ${alphaOut(d.srNo)}` : "drawdown";
  return (
    <>
      <Button danger disabled={busy || !!doing} onClick={() => (st.set({ error: "" }), setAsking("reject"))}>
        {label("Reject")}
      </Button>
      <Button warning disabled={busy || !!doing} onClick={() => (st.set({ error: "" }), setAsking("pushback"))}>
        {label("Pushback")}
      </Button>
      <Button disabled={busy || !!doing} onClick={approve}>
        {label("Approve")}
      </Button>
      {asking && (
        <RemarksDialog
          kind={asking}
          record={record}
          label="Checker Remarks"
          fields={drawdownFields(d)}
          onSubmit={(reason) => send(asking === "reject" ? "Reject" : "Pushback", reason)}
          onClose={() => setAsking(null)}
        />
      )}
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
    // A drawdown requested through the portal says so, with its round and remarks (PortalDrawdown.jsx).
    body: (
      <>
        <DrawdownApprovalBody d={d} canDecide={decides} checker={!!workspace.checker} live={!workspace.modal?.view && !workspace.modal?.readOnly} />
        {d.requestId && (
          <>
            {heading("Pushbacks")}
            <PushbackLog type="DRAWDOWN" id={d.requestId} />
          </>
        )}
      </>
    ),
    // The Drawdown Memo, maker and checker, at every status (human, 2026-10-15).
    tools: <DrawdownMemoButton d={d} />,
    // A portal request's actions are in its Portal Request sub-tab; the footer keeps the rest.
    actions: <DrawdownFooter d={d} checker={!!workspace.checker} modal={workspace.modal} />,
  };
}

/* A portal request's sub-tab (human, 2026-11-20): the customer's round and remarks, and, for a checker, why the
   decision waits (not yet forwarded by the maker). Its buttons are in the pop-up's footer (DrawdownFooter), as a
   drawdown that is not a portal request has them (human, 2026-11-20: "as we were having for the non-portal"). */
function PortalRequestTab({ d, checker, live }) {
  return (
    <div className="portal-request-tab">
      <PortalDrawdownSection d={d} />
      {live && checker && d.status === "Pending" && d.requestId && <PortalCheckerGate d={d}>{null}</PortalCheckerGate>}
    </div>
  );
}

/* The pop-up's footer, the same place for every drawdown: the checker's decision (a portal request's only once the
   maker has forwarded it; the server refuses it too), the maker's actions on a portal request still with them
   (Reject, Return to customer, Verify & forward), else the maker's Edit (LoanDrawdownsMaker.jsx onEdit). Nothing
   on a view-only pop-up. */
function DrawdownFooter({ d, checker, modal }) {
  const { setNotice } = useWorkspace();
  const portal = portalRecordOf(usePortalDrawdowns(), d);
  const live = !modal?.view && !modal?.readOnly;
  if (checker) {
    if (!(d.status === "Pending" && d.requestId)) return null;
    // A portal request: on a live pop-up, and only once the maker has forwarded it (the tab says why not).
    if (portal && (!live || portalDrawdownHold(portal, "requestDecide"))) return null;
    return <DrawdownDecision d={d} />;
  }
  // The maker's Edit (fees and charges included) while the drawdown is still theirs: pending, and for a portal
  // request not yet forwarded to the checker. Reversed drawdowns get Edit & Resubmit from the pop-up's onEdit.
  const withMaker = !portal || portal.stage === PORTAL_STAGES.maker;
  const edit = modal?.onEdit ? (
    <Button secondary={modal.editLabel === "Edit"} onClick={modal.onEdit}>
      {modal.editLabel || "Edit & Resubmit"}
    </Button>
  ) : live && d.status === "Pending" && d.requestId && withMaker ? (
    <Button
      secondary
      onClick={() => {
        if (!requestDrawdownEdit(d)) setNotice("Open Loan & Drawdowns to edit this drawdown.");
      }}
    >
      Edit
    </Button>
  ) : null;
  return (
    <>
      {portal && live && portal.stage === PORTAL_STAGES.maker && d.status === "Pending" && <PortalMakerActions d={d} />}
      {edit}
    </>
  );
}
