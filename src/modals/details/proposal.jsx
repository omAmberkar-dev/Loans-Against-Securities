/* The proposal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React, { useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { runCommand } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { nf, remarks } from "../../forms/fields.js";
import { download } from "../../utils/export.js";
import { date, money, num } from "../../utils/format.js";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { ResultModal } from "../ResultModal.jsx";
import { details, section } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
import { FeeSummary } from "../../forms/FeeCharges.jsx";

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
      setModal({ type: "result", tone: "success", title: "Successfully Approved", lines: [`Sanction No: ${sanctionNo}`, ...deals, ...(r.warning ? [r.warning] : [])] });
    } catch (e) {
      // Still pending: the review stays open, the button comes back, SAP's words are shown.
      setFailure(e.message);
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Button disabled={busy} aria-busy={busy || undefined} onClick={approve}>
        {busy ? (
          <>
            <RefreshCw size={14} className="spin" aria-hidden="true" />
            Approving in SAP…
          </>
        ) : (
          "Approve"
        )}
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
      <Button secondary onClick={decide("Pushback", "proposalReverse", "Pushback remarks")}>
        Pushback
      </Button>
    </>
  );
}

/* The maker sends an application the checker returned back for approval. */
function ResubmitButton({ p }) {
  const { act } = useWorkspace();
  const [busy, setBusy] = useState(false);
  async function resubmit() {
    if (busy) return;
    setBusy(true);
    try {
      await act("proposalResubmit", { id: p.id });
    } catch {
      setBusy(false);
    }
  }
  return (
    <Button disabled={busy} aria-busy={busy || undefined} onClick={resubmit}>
      {busy ? "Resubmitting…" : "Resubmit for approval"}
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
    product,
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
      {p.returned && (
        <div className="notice amber" role="status">
          <span>
            Pushed back to the maker by {p.returnedBy}
            {p.returnedOn ? ` on ${date(p.returnedOn)}` : ""}. Remarks: {p.returnReason}
          </span>
        </div>
      )}
      {p.stage === 99 && p.rejectionReason && (
        <div className="error" role="status">
          Rejected{p.rejectedBy ? ` by ${p.rejectedBy}` : ""}{p.rejectedOn ? ` on ${date(p.rejectedOn)}` : ""}. Remarks: {p.rejectionReason}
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
                render: (r) => (
                  <>
                    <b>{r.name}</b>
                    <small>
                      {[r.securityClass || r.securityId, r.isin]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </>
                ),
              },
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
            ["Total collateral value (₹)", p.collateralValue != null && money(p.collateralValue)],
            ["Max loan amount (₹)", p.maxLoanAmount != null && money(p.maxLoanAmount)],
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
      {p.fees?.length > 0 && section("Fees & Charges", <FeeSummary fees={p.fees} postedOn="the facility" />)}
    </>
  );
  actions = (
    <>
      {checker && <CheckerDecision p={p} />}
      {/* The maker sees the checker's Approve on a pending application, disabled. */}
      {!checker && maker && pendingApproval(p) && (
        <Button disabled tip="Only a checker can approve an application">
          Approve
        </Button>
      )}
      {maker && p.returned && <ResubmitButton p={p} />}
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
                nf("reference", "Revision reason"),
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
      {p.approvedBy && (
        <Button
          secondary
          onClick={() =>
            download(
              p.id + "-sanction.txt",
              `LAS CENTRAL — SANCTION LETTER (SIMULATION)\nReference: ${p.id}\nBorrower: ${customer(p.customerId)?.name}\nProduct: ${product(p.productId)?.name}\nSanctioned limit: ${money(p.sanction)}\nInterest: ${p.rate}% p.a. Actual/365\nTenure: ${p.tenure} months\nInterest frequency: ${p.frequency}\nRepayment: ${p.repayment}\nDrawing is subject to verified KYC, fees, signed agreement, confirmed eligible pledge and current drawing power.\nApproved by: ${p.approvedBy}\nNot a legally executed loan agreement.`,
            )
          }
        >
          <Download size={14} />
          Sanction letter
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
  return { title, sub, body, actions };
}
