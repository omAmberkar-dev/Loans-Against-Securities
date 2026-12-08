/* The proposal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React, { useEffect, useRef, useState } from "react";
import { getSanctions, runCommand } from "../../api/endpoints.js";
import { collateralLineCols } from "../../pages/ApplicationsPage.jsx";
import { Badge, StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { nf, remarks } from "../../forms/fields.js";
import { date, num, pctText } from "../../utils/format.js";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { ResultModal } from "../ResultModal.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { details, section, strip } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
import { FeeSummary } from "../../forms/FeeCharges.jsx";
import { ApprovalTabs } from "../../components/ApprovalTabs.jsx";
import { PushbackLog } from "../../components/PushbackLog.jsx";
import { productTypeText } from "../../forms/collateralMaster.js";

/* "23C" → "Equity": the type's description alone, or the code when LAS has none. */
const collateralTypeName = (code) => productTypeText(code).replace(/^S+ – /, "");
import { SanctionMemoButton } from "./SanctionMemo.jsx";
import { FacilityLink } from "../../pages/loans/trm-deal/FacilityLink.jsx";
import { DealLink, purchaseTransactionText } from "../../pages/loans/trm-deal/DealLink.jsx";
import { lineStatusText, lineTone, pledgingOf } from "../../utils/pledging.js";
import { PledgingHeading, PledgingSummary, tpiLineOf } from "./pledging.jsx";
import { PortalOriginSection, originOf, usePortalOrigins } from "./portalOrigin.jsx";
import { HeldWhileWithCustomer, PortalPushbackButton, withCustomer } from "./PortalPushback.jsx";
import { AgreementSection, DossierPane } from "./agreement.jsx";
import { awaitingAgreement } from "../../utils/sanctionAgreement.js";
import { ClosureDecision, ClosureResubmit, ClosureSection, InitiateClosure } from "./ClosureSection.jsx";
import { closureOf } from "../../utils/closure.js";

/*
 * The checker's Approve: sanctions an application the maker saved (stage 10, 20 or 30).
 * In live mode the server runs three SAP stages before saving the approval — a security
 * deal per collateral line, the facility (SAP's number is the Sanction No), then the
 * LasSanction row (Sanction No, Status 02) — and stops at the first that fails, whose
 * message is shown. The browser never sends a Sanction No or status. Disabled, with a
 * spinner, from the first click until SAP has answered, so a double click cannot create
 * anything twice. onDone runs once the approval is saved, before the result opens.
 */
export function ApproveButton({ p, onDone }) {
  const { data, reload, setModal, setNotice } = useWorkspace();
  // The agreement flow (src/utils/sanctionAgreement.js): Approve offers the agreement, no facility yet.
  const agreement = !!data?.agreementFlow;
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState("");
  const going = useRef(false);
  async function approve() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      // The checker's optional remarks from the box at the bottom of the application go in the audit trail with the approval.
      const remarks = (reviewNotes.get(`approve:${p.id}`) || "").trim();
      const r = await runCommand("proposalAdvance", { id: p.id, approve: true, reference: remarks || "Sanction approved" });
      reviewNotes.delete(`approve:${p.id}`);
      const fresh = await reload();
      onDone?.();
      const saved = fresh?.proposals?.find((x) => x.id === p.id);
      const sanctionNo = r.sanctionNo || saved?.sanctionNo || "";
      /* The review closes (the application is no longer pending) and the compact notice says
         the outcome with SAP's Sanction No. (human, 2026-10-29). A problem beside it (lines
         not stamped, the customer not emailed) opens in red instead of being folded in. */
      const issues = [r.warning, r.email && !r.email.sent && r.email.note].filter(Boolean);
      setModal(issues.length ? { type: "result", tone: "error", title: "Approved, with a problem", lines: issues } : null);
      setNotice(r.message || (agreement ? "Approved — the agreement is sent to the customer." : `Successfully approved — Sanction No. ${sanctionNo}`));
    } catch (e) {
      // Still pending: the review stays open, the button comes back, SAP's words are shown.
      setFailure(e.message);
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Button loading={busy} aria-busy={busy || undefined} onClick={approve}>
        {busy ? "Approving in SAP…" : agreement ? "Approve & send agreement" : "Approve"}
      </Button>
      {failure && (
        <ResultModal
          tone="error"
          title="Approval failed"
          // One paragraph per line: what failed, SAP's words, what SAP holds, what T001 has.
          lines={[...failure.split("\n"), "The application is still pending. Nothing was approved."]}
          onClose={() => setFailure("")}
        />
      )}
    </>
  );
}
/* The maker's optional review notes for the checker (human, 2026-11-25): a box at the bottom of the application itself, not a
   second step after "Send to checker". The text is kept per application so the button, in the footer, sends what the box holds. */
const reviewNotes = new Map();
/* `kind`: "send" (the maker's notes for the checker) or "approve" (the checker's remarks with the approval). */
export function ReviewNotes({ p, kind = "send" }) {
  const key = `${kind}:${p.id}`;
  const [text, setText] = useState(reviewNotes.get(key) || "");
  return (
    <label className="review-notes">
      <textarea
        rows="1"
        maxLength={500}
        placeholder={kind === "approve" ? "Approval remarks (optional)" : "Review notes for the checker (optional)"}
        aria-label={kind === "approve" ? "Approval remarks" : "Review notes for the checker"}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          reviewNotes.set(key, e.target.value);
        }}
      />
    </label>
  );
}
/* The maker's Send to checker (stage 10 or 20): sent at once with the notes from the box above, nothing more to fill in. */
export function SendToCheckerButton({ p }) {
  const { act } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  async function send() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      await act("proposalAdvance", { id: p.id, reference: (reviewNotes.get(`send:${p.id}`) || "").trim() });
      reviewNotes.delete(`send:${p.id}`);
    } catch {
      // act has shown the error; the button comes back so it can be sent again.
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <Button loading={busy} aria-busy={busy || undefined} onClick={send}>
      Send to checker
    </Button>
  );
}

/* An application waiting for the checker: saved by the maker (stage 10, 20 or 30) and
   not returned to the maker. */
export const pendingApproval = (p) =>
  !!p && [10, 20, 30].includes(p.stage) && !p.returned;
/* Approved by the checker (stage 31 onwards, not rejected): listed under Sanctions. */
export const isApproved = (p) => !!p && p.stage >= 31 && p.stage !== 99;

/*
 * The checker's three decisions on a pending application: Approve (SAP facility and
 * Sanction No), Reject, or Pushback (return to the maker). onDone closes the dialog it sits in before
 * the reason form opens (the Sanctions tab's own dialog).
 */
export function CheckerDecision({ p, onDone }) {
  const { data, form } = useWorkspace();
  const origin = originOf(usePortalOrigins(), p);
  // The checker decides only at Sanction approval (30), after the maker has sent the application on (human, 2026-11-22).
  if (!pendingApproval(p) || p.stage !== 30) return null;
  // Returned to the customer for correction (Pushback to Customer): nothing to decide until they resubmit it.
  if (withCustomer(origin))
    return (
      <span className="form-waiting" role="status">
        With the customer for correction since {origin.pushback.returnedAt?.slice(0, 10)}: no decision until they resubmit it.
      </span>
    );
  /* Only once TPI has pledged its collateral (human, 2026-11-03); the server refuses the
     decisions otherwise too (pledging.controller.mjs checkPledgedForChecker). Not in the agreement
     flow (human, 2026-11-17): the checker decides on the Dossier, and the pledge follows the signature. */
  const pledging = pledgingOf(p, data.pledging);
  if (!data.agreementFlow && pledging.code !== "pledged" && pledging.code !== "extra")
    return (
      <span className="form-waiting" role="status">
        No decision yet: collateral pledging is {pledging.label}.
      </span>
    );
  const decide = (title, action, label) => () => {
    onDone?.();
    // A reason only: the narrow dialog, its remarks box a readable width (human, 2026-11-03).
    form(title, action, [remarks("reference", label)], {}, { id: p.id }, undefined, undefined, undefined, undefined, "narrow");
  };
  // The checker's order on every screen (human, 2026-10-29): Reject, Pushback, Approve.
  return (
    <>
      <Button secondary danger onClick={decide("Reject application", "proposalReject", "Rejection remarks")}>
        Reject
      </Button>
      <Button warning onClick={decide("Pushback", "proposalReverse", "Pushback remarks")}>
        Pushback
      </Button>
      {/* No Pushback to Customer here: one step back (human, 2026-12-07). The maker sends it on to the customer. */}
      <ApproveButton p={p} onDone={onDone} />
    </>
  );
}

/* Edit: the whole sanction form, filled in as saved (human, 2026-10-29), for an application
   still waiting for the checker (proposalEdit); Edit & Resubmit: the same, for one the checker
   pushed back (proposalResubmit). Either saves to this application, never a new one
   (forms/workflowForms.js proposalForm). */
function EditTermsButton({ p, resubmit }) {
  const { editProposal } = useWorkspace();
  const edit = () => editProposal(p, resubmit);
  return resubmit ? (
    <Button onClick={edit}>Edit &amp; Resubmit</Button>
  ) : (
    <Button secondary onClick={edit} tip="Change the collateral, amount, dates, penal interest or fees before the checker decides">
      Edit
    </Button>
  );
}

/*
 * The checker's decision on collateral added to an approved sanction (human, 2026-11-04): Approve
 * only once TPI has pledged every added line (the server checks TPI again and makes the purchase
 * deals); Reject with a reason removes the lines from SAP.
 */
export function AdditionDecision({ p }) {
  const { data, form, reload, setModal, setNotice } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState("");
  const going = useRef(false);
  const pending = p.pendingCollateralLines || [];
  if (!pending.length) return null;
  const tpi = additionPledging(p, data.pledging);
  const reject = () =>
    form(
      "Reject added collateral",
      "collateralAdditionDecide",
      [remarks("remarks", "Rejection remarks")],
      {},
      { id: p.id, decision: "Reject" },
      undefined,
      undefined,
      undefined,
      undefined,
      "narrow",
    );
  async function approve() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      const r = await runCommand("collateralAdditionDecide", { id: p.id, decision: "Approve" });
      await reload();
      setModal({ type: "proposal", id: p.id });
      setNotice(r.message || "Added collateral approved.");
    } catch (e) {
      setFailure(e.message);
    } finally {
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      {failure && (
        <span className="error" role="alert">
          {failure}
        </span>
      )}
      <Button secondary danger onClick={reject}>
        Reject added collateral
      </Button>
      <Button
        loading={busy}
        disabled={!tpi.pledged}
        tip={tpi.pledged ? "Creates the purchase deals and adds the collateral to the sanction in SAP" : `Waiting for TPI: ${tpi.label}`}
        onClick={approve}
      >
        Approve added collateral
      </Button>
    </>
  );
}

/* TPI's state of the added lines: { pledged, label, statusOf(securityClass) }. */
function additionPledging(p, pledging) {
  const lines = pledgingOf(p, pledging).lines || [];
  const un = (v) => alphaOut(String(v ?? ""));
  const statusOf = (cls) => {
    const l = lines.find((x) => un(x.security) === un(cls));
    return !l ? "Not in TPI" : String(l.status).trim() === "02" ? "Pledged" : l.statusDesc || "Initiated";
  };
  const states = (p.pendingCollateralLines || []).map((l) => statusOf(l.securityClass));
  const pledged = states.length > 0 && states.every((x) => x === "Pledged");
  return { pledged, label: pledged ? "Pledged" : [...new Set(states)].join(", "), statusOf };
}

/* The collateral of an application LAS holds no lines for (its Collateral section read empty): the
   lines SAP holds on its sanction record, in the same table as the sanction screens. Matched by the
   record id (`${CompanyCode}/${SrNo}`, as ApplicationsPage asRecord keys it). */
function SapSanctionCollateral({ p, data }) {
  const [record, setRecord] = useState(null);
  useEffect(() => {
    let current = true;
    getSanctions(data)
      .then((r) => current && setRecord((r?.records || []).find((s) => s.id === `${p.companyCode}/${p.sapSrNo}`) || { CollateralLines: [] }))
      .catch(() => current && setRecord({ CollateralLines: [] }));
    return () => {
      current = false;
    };
  }, [data, p.companyCode, p.sapSrNo]);
  if (!record) return null;
  return (
    <Table
      cols={collateralLineCols(record.CompanyCode || p.companyCode, true)}
      rows={(record.CollateralLines || []).map((l) => ({ ...l, id: l.Security }))}
      name="Collateral lines"
      plain
      compact
      tableClassName="collateral-view"
    />
  );
}

export function proposalDetail(workspace) {
  const {
    advance,
    checker,
    customer,
    data,
    drawdown,
    form,
    maker,
    modal,
    proposal,
    receipt,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const p = proposal(modal.id);
  // SAP's number for the application (its ZFS_LAS_WEB_T001 serial number) when SAP holds it.
  title = p.sapSrNo ? `Application ${alphaOut(p.sapSrNo)}` : p.id;
  sub = [customer(p.customerId)?.name, p.companyCode && `Company code ${p.companyCode}`].filter(Boolean).join(" · ");
  const c = customer(p.customerId);
  // TPI's pledging, in the collateral section: with the checker before the decision, with the
  // maker until it is pledged.
  const pledging = pledgingOf(p, data.pledging);
  const showPledging = (pendingApproval(p) && !data.agreementFlow) || awaitingAgreement(p) || pledging.lines.length > 0;
  // The facility's closure (src/utils/closure.js); whether the maker may start one is read when the popup opens.
  const closure = closureOf(p, data.closures);
  body = (
    <div className="proposal-preview">
      {/* Two sub-tabs, as every approval pop-up (human, 2026-11-05): the application first, its
          Fees & Charges second; the remarks for Reject / Pushback are asked in their own pop-up. */}
      <ApprovalTabs
        label="Application Details"
        details={
          <>
      {/* The summary strip (human, 2026-11-19): the amount, who it is for, and where it stands. */}
      {strip([
        p.stage >= 31 && p.sanction != null
          ? ["Sanctioned amount (₹)", num(p.sanction), "lead"]
          : ["Requested amount (₹)", p.requested > 0 && num(p.requested), "lead"],
        ["Customer", c ? `${c.customerCode || p.customerId} – ${c.name}` : p.customerId],
        // SAP's facility number (FinancialTransaction), set when the checker approves.
        // It opens SAP's display of the facility (FacilityLink; human, 2026-11-02).
        [
          "Facility No",
          p.sanctionNo ? (
            <FacilityLink number={p.sanctionNo} companyCode={p.companyCode} />
          ) : awaitingAgreement(p) ? (
            "Created once the agreement is signed and the collateral pledged"
          ) : p.stage < 31 ? (
            "Pending sanction approval"
          ) : (
            ""
          ),
        ],
        ["Stage", p.returned ? "Returned to maker" : data.stages?.[p.stage]],
      ])}
      {/* Sanction details and Loan details side by side (one column on a narrow screen). */}
      <div className="pr-pair">
      {/* Sanction details: the facility, its request and stage, and when the checker approved it. */}
      {details(
        [
          ["Request Id", p.sapSrNo],
          ["Company code", p.companyCode && <CompanyCode code={p.companyCode} />],
          ["Facility No", p.sanctionNo && <FacilityLink number={p.sanctionNo} companyCode={p.companyCode} />],
          ["Stage", p.returned ? "Returned to maker" : data.stages?.[p.stage]],
          ["Approved", p.approvedOn && `${date(p.approvedOn)}${p.approvedBy ? ` by ${p.approvedBy}` : ""}`],
        ],
        "Sanction details",
      )}
      {details(
        [
          // SAP's RequestedAmount reads 0 when none was saved (at least ₹1 when one was); the
          // summary strip leads with the sanctioned amount once there is one, so the requested one stays here.
          ["Requested amount (₹)", p.sanction != null && p.stage >= 31 && p.requested > 0 && num(p.requested)],
          ["Start date", p.startDate && date(p.startDate)],
          ["End date", p.endDate && date(p.endDate)],
          // 0 reads blank (human, 2026-11-03): SAP holds an unset PenalInterest as 0.
          ["Penal interest (%)", pctText(p.penalCharges)],
        ],
        "Loan details",
      )}
      </div>
      {/* In the form's order: collateral above the loan terms. One section with TPI's pledging
          (human, 2026-11-09: "merge and have a compact no scroll view"): TPI's status above the
          lines, each line's own TPI status and demat number as columns. */}
      {section(
        showPledging ? <PledgingHeading p={p} /> : "Collateral",
        <>
          {showPledging && <PledgingSummary p={p} error={modal.pledgingError} />}
          {!(p.collateralLines || []).length ? <SapSanctionCollateral p={p} data={data} /> : <Table
            cols={[
              /* Lines from the collateral master carry its product type and SAP security
                 class; older ones (the seed's) a collateral type and a master price. */
              {
                key: "productType",
                label: "Type",
                // The description alone on screen ("Equity", human 2026-11-11); the export keeps the code.
                render: (r) => collateralTypeName(r.productType || r.collateralType),
                export: (r) => productTypeText(r.productType || r.collateralType),
              },
              // Security, class and ISIN in one cell, so the line fits without scrolling.
              {
                key: "name",
                label: "Security",
                render: (r) => (
                  <>
                    <b>{r.name}</b>
                    <small className="muted" style={{ display: "block" }}>
                      {[r.securityClass || r.securityId, r.isin].filter(Boolean).join(" · ")}
                    </small>
                  </>
                ),
                export: (r) => [r.name, r.securityClass || r.securityId, r.isin].filter(Boolean).join(" · "),
              },
              { key: "quantity", label: "Qty", render: (r) => num(r.quantity) },
              ...(p.collateralLines || []).some((l) => l.price != null)
                ? [{ key: "price", label: "Price (₹)", render: (r) => num(r.price) }]
                : [],
              // Per unit, as typed; the total is quantity × that value.
              ...(p.collateralLines || []).some((l) => l.unitValue != null)
                ? [{ key: "unitValue", label: "Unit value (₹)", render: (r) => (r.unitValue == null ? "—" : num(r.unitValue)) }]
                : [],
              // Only once the line has a quantity and a collateral value: never a made-up 0.00.
              { key: "value", label: "Total value (₹)", render: (r) => (r.value == null ? "—" : num(r.value)) },
              {
                key: "ltvPercent",
                label: "LTV",
                render: (r) => (r.ltvPercent == null ? "—" : pctText(r.ltvPercent)),
              },
              {
                key: "maxLoanAmount",
                label: "Max loan (₹)",
                render: (r) =>
                  r.maxLoanAmount == null ? "—" : num(r.maxLoanAmount),
              },
              /* The line's purchase security deal (T003 PurTransaction; human, 2026-11-03), made
                 by the checker's Approve and opening SAP's display. Before it: not created yet. */
              {
                key: "transaction",
                label: "Purchase txn",
                keep: true,
                render: (r) => (
                  <DealLink
                    number={r.transaction}
                    companyCode={p.companyCode}
                    empty={pendingApproval(p) || p.returned ? "Not created yet" : "—"}
                  />
                ),
                export: (r) => purchaseTransactionText([r.transaction]),
              },
              // TPI's own line: its pledging status and demat number.
              ...(showPledging && pledging.lines.length
                ? [
                    {
                      key: "tpiStatus",
                      label: "TPI",
                      keep: true,
                      render: (r) => {
                        const l = tpiLineOf(pledging, r);
                        return l ? <StatusBadge tone={lineTone(l)}>{lineStatusText(l)}</StatusBadge> : "Not in TPI";
                      },
                      export: (r) => (tpiLineOf(pledging, r) ? lineStatusText(tpiLineOf(pledging, r)) : "Not in TPI"),
                    },
                    { key: "demat", label: "Demat no.", render: (r) => tpiLineOf(pledging, r)?.dematNumber || "—", export: (r) => tpiLineOf(pledging, r)?.dematNumber || "" },
                  ]
                : []),
            ]}
            rows={(p.collateralLines || []).map((l, i) => ({ ...l, id: l.lineNo || `${l.securityId}-${i}` }))}
            name="Collateral details"
            plain
            compact
            tableClassName="collateral-view"
          />}
          {details([
            // The label names the currency: the figure has no "₹" of its own (human, 2026-10-29).
            ["Total collateral value (₹)", p.collateralValue != null && num(p.collateralValue)],
            ["Max loan amount (₹)", p.maxLoanAmount != null && num(p.maxLoanAmount)],
          ])}
        </>,
      )}
      {/* Collateral added after approval, waiting for TPI's pledging and the checker (human, 2026-11-04). */}
      {(p.pendingCollateralLines || []).length > 0 &&
        section(
          "Added collateral awaiting approval",
          <>
            <p className="notice amber" role="status">
              Added to the sanction in SAP and sent to TPI for pledging. It counts towards the sanction once TPI has pledged
              it and the checker approves it; the approval creates its purchase deals.
            </p>
            <Table
              cols={[
                { key: "productType", label: "Collateral type", render: (r) => productTypeText(r.productType), export: (r) => productTypeText(r.productType) },
                { key: "name", label: "Security", render: (r) => <b>{r.name}</b> },
                { key: "securityClass", label: "Security class" },
                { key: "isin", label: "ISIN" },
                { key: "quantity", label: "Quantity", render: (r) => num(r.quantity) },
                { key: "unitValue", label: "Collateral value (₹)", render: (r) => (r.unitValue == null ? "—" : num(r.unitValue)) },
                { key: "value", label: "Total value (₹)", render: (r) => (r.value == null ? "—" : num(r.value)) },
                { key: "ltvPercent", label: "LTV (%)", render: (r) => (r.ltvPercent == null ? "—" : pctText(r.ltvPercent)) },
                { key: "maxLoanAmount", label: "Max loan (₹)", render: (r) => (r.maxLoanAmount == null ? "—" : num(r.maxLoanAmount)) },
                {
                  key: "tpi",
                  label: "TPI pledging",
                  keep: true,
                  render: (r) => <Badge>{additionPledging(p, data.pledging).statusOf(r.securityClass)}</Badge>,
                  export: (r) => additionPledging(p, data.pledging).statusOf(r.securityClass),
                },
              ]}
              rows={p.pendingCollateralLines.map((l) => ({ ...l, id: l.securityId || l.securityClass }))}
              name="Added collateral awaiting approval"
              plain
            />
          </>,
        )}
      {/* Application and customer: when it was raised, the customer, and the portal's account of it, if it came from there. */}
      {details(
        [
          ["Raised", p.createdAt && `${date(p.createdAt)}${p.createdBy ? ` by ${p.createdBy}` : ""}`],
          // LAS's own reference, only where SAP has not numbered the application.
          ["LAS reference", !p.sapSrNo && p.id],
        ],
        "Application",
      )}
      {/* After the checker's Approve in the agreement flow: the agreement, the pledge, the facility. */}
      <AgreementSection p={p} />
      {/* Applied through the portal: the customer's own words, for the maker and the checker alike. */}
      <PortalOriginSection p={p} />
      {details(
        [
          ["Customer type", c?.type],
          ["Business partner (SAP)", p.partner && `${p.partner}${p.partnerDesc ? ` – ${p.partnerDesc}` : ""}`],
        ],
        "Customer",
      )}
      {/* Who decided is not in SAP, and the remarks only once ZFS_LAS_WEB_T001 has a field
          for them (loan-sanction.mjs lasSanctionRemarks): "none recorded" rather than a blank. */}
      {p.returned && (
        <div className="notice amber" role="status">
          <span>
            Pushed back to the maker{p.returnedBy ? ` by ${p.returnedBy}` : ""}
            {p.returnedOn ? ` on ${date(p.returnedOn)}` : ""}. Remarks: {p.returnReason || "none recorded"}
          </span>
        </div>
      )}
      {p.stage === 99 && (
        <div className="error" role="status">
          Rejected{p.rejectedBy ? ` by ${p.rejectedBy}` : ""}{p.rejectedOn ? ` on ${date(p.rejectedOn)}` : ""}. Remarks:{" "}
          {p.rejectionReason || "none recorded"}
        </div>
      )}
      {/* Every pushback, the checker's to the maker and the maker's to the customer (SAP's return rounds, LOAN_APP). */}
      {p.sapSrNo && section("Pushbacks", <PushbackLog type="LOAN_APP" id={p.id} />)}
          </>
        }
        // Only once a closure has been initiated (human, 2026-11-17).
        extra={closure && { title: "Loan Closure", content: <ClosureSection p={p} closure={closure} /> }}
        /* The maker's Fee/Charges (SAP's ZFS_LAS_WEB_T005), posted on the facility at the checker's Approve. */
        fees={section(
          "Fees & Charges",
          p.fees?.length > 0 ? (
            <FeeSummary fees={p.fees} postedOn="the facility" compact highlightTotals defaultDate={p.startDate} />
          ) : (
            <p className="panel-note">No fees or charges on this application.</p>
          ),
        )}
      />
    </div>
  );
  actions = (
    <>
      {checker && <CheckerDecision p={p} />}
      {checker && <AdditionDecision p={p} />}
      {/* No Approve for the maker (human, 2026-10-28): the checker's alone, and the
          server refuses it to a maker too (proposalAdvance). The maker may edit a pending one. */}
      {maker && pendingApproval(p) && !p.approvedBy && <EditTermsButton p={p} />}
      {/* Pushback to Customer, for an application the customer made on the portal: the maker's too, before it goes to the checker. */}
      {maker && [10, 20].includes(p.stage) && <PortalPushbackButton p={p} />}
      {maker && p.returned && (
        <HeldWhileWithCustomer p={p}>
          <EditTermsButton p={p} resubmit />
        </HeldWhileWithCustomer>
      )}
      {/* The maker's own steps before the checker (human, 2026-11-22): send it on with its fees, or reject it. */}
      {maker && [10, 20].includes(p.stage) && !p.returned && (
        <>
          <SendToCheckerButton p={p} />
          <Button
            secondary
            danger
            onClick={() =>
              form("Reject application", "proposalReject", [remarks("reference", "Rejection remarks")], {}, { id: p.id }, undefined, undefined, undefined, undefined, "narrow")
            }
          >
            Reject
          </Button>
        </>
      )}
      {/* No Initiate Pledging for the maker (human, 2026-11-18): pledging starts with the saved
          application, or, in the agreement flow, with the customer's signature; a TPI failure is
          retried by LAS's job (sanction-pipeline.mjs). */}
      {p.stage >= 31 && p.stage < 70 && maker && (
        <Button onClick={() => advance(p)}>
          {"Complete " + data.stages[p.stage]}
        </Button>
      )}
      {/* No Add collateral here (human, 2026-11-09): before approval the collateral is changed in
          the Edit form; after it, more collateral is pledged only from the Limit Monitoring
          Report's Pledge Extra Collateral (LimitMonitoringReport.jsx). */}
      {maker && [70, 80].includes(p.stage) && (
        <Button onClick={() => drawdown(p.id)}>Request drawdown</Button>
      )}
      {maker && [70, 80].includes(p.stage) && (
        <Button
          secondary
          onClick={() =>
            form(
              "Request limit revision",
              "limitRequest",
              [
                nf("amount", "New sanction limit (₹)", {
                  type: "number",
                  // The sanction as it stands (at least ₹1); none, and the field opens empty, not 0.
                  default: p.sanction > 0 ? p.sanction : "",
                }),
                // A request: the reason is optional (rejecting or reversing needs one).
                nf("reference", "Revision reason", { required: false }),
              ],
              {},
              { proposalId: p.id },
              undefined,
              undefined,
              undefined,
              undefined,
              "narrow",
            )
          }
        >
          Revise limit
        </Button>
      )}
      {maker && p.stage === 80 && (
        <Button secondary onClick={() => receipt(p.id)}>
          Record receipt
        </Button>
      )}
      {/* Loan Closure (human, 2026-11-17): the maker initiates it only when no dues remain, the
          checker decides it with the draft documents in view (ClosureSection.jsx). Replaces the
          checker's direct Close facility. */}
      {maker && <InitiateClosure p={p} closure={closure} />}
      {checker && <ClosureDecision closure={closure} />}
      {maker && <ClosureResubmit closure={closure} />}
    </>
  );
  /* The checker deciding in the agreement flow sees the Dossier on screen beside the application, to
     compare the two before Approve (human, 2026-11-19): no button to open it. */
  if (checker && pendingApproval(p) && data.agreementFlow)
    body = (
      <div className="dossier-review">
        <section className="dossier-review-pane" aria-label="Application details">
          <div className="dossier-review-head">
            <h3>Application (as entered)</h3>
          </div>
          <div className="dossier-review-scroll">{body}</div>
        </section>
        <section className="dossier-review-pane" aria-label="Sanction Dossier">
          <DossierPane p={p} />
        </section>
      </div>
    );
  /* The Sanction Memo, maker and checker, at every stage (human, 2026-10-15): a tool, so a
     view-only popup (a hyperlink on another screen) shows it too. */
  /* The notes for the checker (maker) or the approval remarks (checker), pinned under the scrolling application (ModalHost). */
  const pinned =
    maker && [10, 20].includes(p.stage) && !p.returned ? (
      <ReviewNotes p={p} />
    ) : checker && pendingApproval(p) && p.stage === 30 ? (
      <ReviewNotes p={p} kind="approve" />
    ) : null;
  return { title, sub, body, actions, pinned, tools: <SanctionMemoButton p={p} /> };
}
