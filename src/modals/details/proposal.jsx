/* The proposal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React, { useRef, useState } from "react";
import { runCommand } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { nf, remarks } from "../../forms/fields.js";
import { date, money, num } from "../../utils/format.js";
import { indian } from "../../utils/amount.js";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { ResultModal, emailResultLines } from "../ResultModal.jsx";
import { details, section } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
import { FeeSummary } from "../../forms/FeeCharges.jsx";
import { SanctionMemoButton } from "./SanctionMemo.jsx";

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
  const { reload, setModal } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState("");
  const going = useRef(false);
  async function approve() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      const r = await runCommand("proposalAdvance", { id: p.id, approve: true, reference: "Sanction approved" });
      const fresh = await reload();
      onDone?.();
      const saved = fresh?.proposals?.find((x) => x.id === p.id);
      const sanctionNo = r.sanctionNo || saved?.sanctionNo || "";
      // Each collateral line's security deal, as SAP numbered it.
      const deals = (saved?.securityDeals || []).map((d) => `Collateral ${d.securityClass}: transaction ${d.number}`);
      // Replaces the review dialog: the application is no longer pending.
      setModal({
        type: "result",
        tone: "success",
        title: "Successfully Approved",
        // The customer's email with the Sanction Memo (or why it was not sent).
        lines: [`Sanction No: ${sanctionNo}`, ...deals, ...(r.warning ? [r.warning] : []), ...emailResultLines(r.email)],
      });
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
        {busy ? "Approving in SAP…" : "Approve"}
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
  const { form } = useWorkspace();
  if (!pendingApproval(p)) return null;
  const decide = (title, action, label) => () => {
    onDone?.();
    form(title, action, [remarks("reference", label)], {}, { id: p.id });
  };
  return (
    <>
      <ApproveButton p={p} onDone={onDone} />
      <Button secondary danger onClick={decide("Reject application", "proposalReject", "Rejection remarks")}>
        Reject
      </Button>
      <Button warning onClick={decide("Pushback", "proposalReverse", "Pushback remarks")}>
        Pushback
      </Button>
    </>
  );
}

/* The loan terms a maker may correct before approval, filled in as saved (human,
   2026-10-27 / 2026-10-28): the sanction amount, the dates and the penal interest, on one
   line as on New loan application. The customer, company code and collateral lines are
   SAP's keys and rows and stay as they are; the max loan the collateral allows still caps
   the amount. The form keeps what was typed when the save fails. */
const termFields = (p) => [
  nf("requested", "Sanction Amount (₹)", {
    type: "amount",
    min: 1,
    minMessage: "Must be at least ₹1.",
    placeholder: "e.g. 20,00,000 or 20L",
    row: "terms",
    check: (v) =>
      p.maxLoanAmount != null && v.requested > p.maxLoanAmount
        ? `Cannot exceed the max loan amount of ${indian(p.maxLoanAmount, true)}.`
        : "",
  }),
  nf("startDate", "Start date", { type: "date", row: "terms", width: "132px" }),
  nf("endDate", "End date", {
    type: "date",
    row: "terms",
    width: "132px",
    check: (v) => (v.startDate && v.endDate && v.endDate < v.startDate ? "Cannot be before the start date." : undefined),
  }),
  nf("penalCharges", "Penal interest (%)", {
    type: "percent",
    required: false,
    placeholder: "e.g. 2%",
    row: "terms",
    check: (v) => (v.penalCharges > 50 ? "Cannot be more than 50%." : undefined),
  }),
];
const savedTerms = (p) => ({
  requested: indian(p.requested),
  startDate: p.startDate || "",
  endDate: p.endDate || "",
  penalCharges: p.penalCharges == null ? "" : p.penalCharges + "%",
});

/* Edit & Resubmit: an application the checker pushed back goes back for approval
   (proposalResubmit). Edit: one still pending is corrected in place, on the same SAP row,
   and stays in the checker's queue (proposalEdit). */
function EditTermsButton({ p, resubmit }) {
  const { form, setModal } = useWorkspace();
  const edit = () =>
    form(
      resubmit ? "Edit & resubmit application" : `Edit application ${p.sapSrNo || p.id}`,
      resubmit ? "proposalResubmit" : "proposalEdit",
      termFields(p),
      savedTerms(p),
      { id: p.id },
      () => setModal({ type: "proposal", id: p.id }),
      undefined,
      resubmit ? "Resubmit for approval" : "Save changes",
    );
  return resubmit ? (
    <Button onClick={edit}>Edit &amp; Resubmit</Button>
  ) : (
    <Button secondary onClick={edit} tip="Correct the amount, dates or penal interest before the checker decides">
      Edit
    </Button>
  );
}

export function proposalDetail(workspace) {
  const {
    addCollateral,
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
  title = p.sapSrNo ? `Application ${p.sapSrNo}` : p.id;
  sub = [customer(p.customerId)?.name, p.companyCode && `Company code ${p.companyCode}`].filter(Boolean).join(" · ");
  const c = customer(p.customerId);
  body = (
    <>
      {details(
        [
          ["Sanction Request No.", p.sapSrNo],
          ["Company code", p.companyCode && <CompanyCode code={p.companyCode} />],
          // SAP's facility number (FinancialTransaction), set when the checker approves.
          ["Facility No", p.sanctionNo || (p.stage < 31 ? "Pending sanction approval" : "")],
          ["Stage", p.returned ? "Returned to maker" : data.stages?.[p.stage]],
          ["Raised", p.createdAt && `${date(p.createdAt)}${p.createdBy ? ` by ${p.createdBy}` : ""}`],
          ["Approved", p.approvedOn && `${date(p.approvedOn)}${p.approvedBy ? ` by ${p.approvedBy}` : ""}`],
          // LAS's own reference, only where SAP has not numbered the application.
          ["LAS reference", !p.sapSrNo && p.id],
        ],
        "Application",
      )}
      {details(
        [
          ["Customer", c ? `${c.customerCode || p.customerId} – ${c.name}` : p.customerId],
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
      {/* In the form's order: collateral above the loan terms. */}
      {section(
        "Collateral",
        <>
          <Table
            cols={[
              /* Lines from the collateral master carry its product type and SAP security
                 class; older ones (the seed's) a collateral type and a master price. */
              {
                key: "productType",
                label: "Collateral type",
                render: (r) => r.productType || r.collateralType,
                export: (r) => r.productType || r.collateralType,
              },
              {
                key: "name",
                label: "Security",
                render: (r) => <b>{r.name}</b>,
              },
              { key: "securityClass", label: "Security class", render: (r) => r.securityClass || r.securityId, export: (r) => r.securityClass || r.securityId },
              { key: "isin", label: "ISIN" },
              { key: "quantity", label: "Quantity", render: (r) => num(r.quantity) },
              ...(p.collateralLines || []).some((l) => l.price != null)
                ? [{ key: "price", label: "Price (₹)", render: (r) => num(r.price) }]
                : [],
              // Per unit, as typed; the total is quantity × that value.
              ...(p.collateralLines || []).some((l) => l.unitValue != null)
                ? [{ key: "unitValue", label: "Collateral value (₹)", render: (r) => (r.unitValue == null ? "—" : num(r.unitValue)) }]
                : [],
              { key: "value", label: "Total value (₹)", render: (r) => num(r.value) },
              {
                key: "ltvPercent",
                label: "LTV (%)",
                render: (r) => (r.ltvPercent == null ? "—" : r.ltvPercent + "%"),
              },
              {
                key: "maxLoanAmount",
                label: "Max loan (₹)",
                render: (r) =>
                  r.maxLoanAmount == null ? "—" : num(r.maxLoanAmount),
              },
            ]}
            rows={(p.collateralLines || []).map((l) => ({ ...l, id: l.securityId }))}
            name="Collateral details"
            plain
          />
          {details([
            ["Total collateral value (₹)", p.collateralValue != null && money(p.collateralValue), "is-total"],
            ["Max loan amount (₹)", p.maxLoanAmount != null && money(p.maxLoanAmount), "is-total"],
          ])}
        </>,
      )}
      {details(
        [
          ["Requested amount (₹)", money(p.requested)],
          ["Sanctioned amount (₹)", p.stage >= 31 && p.sanction != null && money(p.sanction)],
          ["Start date", p.startDate && date(p.startDate)],
          ["End date", p.endDate && date(p.endDate)],
          ["Penal interest (%)", p.penalCharges != null && p.penalCharges + "%"],
        ],
        "Loan terms",
      )}
      {/* The maker's Fee/Charges (SAP's ZFS_LAS_WEB_T005), posted on the facility at the checker's Approve. */}
      {p.fees?.length > 0 && section("Fees & Charges", <FeeSummary fees={p.fees} postedOn="the facility" highlightTotals />)}
    </>
  );
  actions = (
    <>
      {checker && <CheckerDecision p={p} />}
      {/* No Approve for the maker (human, 2026-10-28): the checker's alone, and the
          server refuses it to a maker too (proposalAdvance). The maker may edit a pending one. */}
      {maker && pendingApproval(p) && !p.approvedBy && <EditTermsButton p={p} />}
      {maker && p.returned && <EditTermsButton p={p} resubmit />}
      {/* Stages 10 and 20 have no maker step: the checker decides them directly. */}
      {p.stage >= 31 && p.stage < 70 && maker && (
        <Button onClick={() => advance(p)}>
          {"Complete " + data.stages[p.stage]}
        </Button>
      )}
      {maker && p.stage < 90 && (
        <Button secondary onClick={() => addCollateral(p.id)}>
          Add collateral
        </Button>
      )}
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
                  default: p.sanction,
                }),
                // A request: the reason is optional (rejecting or reversing needs one).
                nf("reference", "Revision reason", { required: false }),
              ],
              {},
              { proposalId: p.id },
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
      {checker && p.stage === 80 && (
        <Button
          secondary
          onClick={() =>
            form(
              "Close facility",
              "closeLoan",
              [nf("reference", "Closure review notes")],
              {},
              { id: p.id },
            )
          }
        >
          Close facility
        </Button>
      )}
    </>
  );
  /* The Sanction Memo, maker and checker, at every stage (human, 2026-10-15): a tool, so a
     view-only popup (a hyperlink on another screen) shows it too. */
  return { title, sub, body, actions, tools: <SanctionMemoButton p={p} /> };
}
