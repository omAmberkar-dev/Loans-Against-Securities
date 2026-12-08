/*
 * Loan Closure in the facility's popup (human, 2026-11-17). Nothing here shows until a closure has
 * been initiated, except the maker's Initiate Closure button (and the refund notice) on a facility
 * with no dues. The button opens the two documents, the Closure Letter and the No Dues Certificate,
 * for the maker to review; they are final, and what he sends the checker sees and the customer is
 * emailed unchanged (human, 2026-11-17). Once a closure exists the popup gains a "Loan Closure" tab:
 * its status, who raised and approved it, its steps, and the same two documents in a PDF viewer. The
 * rules are src/utils/closure.js; the commands (closureInitiate, closureDecide) are the server's.
 */
import React, { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { getClosureCheck, getPortalClosureRequests } from "../../api/endpoints.js";
import { markedRemark } from "../../../server/services/portal-closure-ref.mjs";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { savePdf } from "../../components/PdfViewer.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { remarks } from "../../forms/fields.js";
import {
  closureDocumentModel,
  closureLetterFileName,
  closureLetterPdf,
  noDuesCertificatePdf,
  noDuesFileName,
} from "../../pages/closure/closureDocuments.js";
import { CLOSURE_STATUS, CLOSURE_STEPS, closureEligibility, closureProgress, closureTone, isOpenClosure, noteOf, stepOf, stepTone } from "../../utils/closure.js";
import { date, num } from "../../utils/format.js";
import { Table } from "../../components/Table.jsx";
import { details, section } from "./detailsGrid.jsx";
import { PushbackLog } from "../../components/PushbackLog.jsx";

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const DOCUMENTS = [
  { key: "letter", title: "Loan Closure Letter", file: closureLetterFileName, pdf: closureLetterPdf },
  { key: "certificate", title: "No Dues Certificate", file: noDuesFileName, pdf: noDuesCertificatePdf },
];

/* What the server says the facility owes and the customer holds (GET /api/closure/check), read when
   the popup opens, for an active facility with no closure under way. null until it answers, and
   after a failure (then nothing is offered: never a guess). */
function useClosureCheck(p, closure) {
  const [check, setCheck] = useState(null);
  const wanted = p?.stage === 80 && !isOpenClosure(closure);
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    setCheck(null);
    getClosureCheck(p.id).then(
      (r) => live && setCheck(r),
      () => live && setCheck(null),
    );
    return () => {
      live = false;
    };
  }, [wanted, p?.id]);
  return check;
}

/* The two documents as blob: URLs for as long as the caller is mounted: [{ key, title, url, name }]. */
function useDocumentUrls(p, closure, customerName) {
  const [urls, setUrls] = useState([]);
  useEffect(() => {
    const m = closureDocumentModel(p, closure, { customerName, today: today() });
    const made = DOCUMENTS.map((d) => ({ key: d.key, title: d.title, name: d.file(m), url: URL.createObjectURL(new Blob([d.pdf(m)], { type: "application/pdf" })) }));
    setUrls(made);
    return () => made.forEach((d) => URL.revokeObjectURL(d.url));
  }, [p, closure, customerName]);
  return urls;
}

/* The maker's review of the two final documents, and Send to checker (no remarks: those are the checker's).
   A refusal is shown here; success closes it (act closes the popups). The documents fill the dialog. */
export function InitiateDialog({ p, onClose }) {
  const { act, customer } = useWorkspace();
  const docs = useDocumentUrls(p, undefined, customer(p.customerId)?.name || p.partnerDesc);
  const [which, setWhich] = useState(DOCUMENTS[0].key);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // The customer's request for this facility, if it has one still with the maker (portal-closures.mjs): the Initiate answers it, by
  // starting its remark with the request's id, which is how SAP's closure and the request find each other.
  const asking = useRef(null);
  if (!asking.current)
    asking.current = getPortalClosureRequests().then(
      (r) => (r.requests || []).find((x) => x.waiting && x.proposalId === p.id) || null,
      () => null,
    );
  const shown = docs.find((d) => d.key === which);
  async function send() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const asked = await asking.current;
      await act("closureInitiate", { id: p.id, ...(asked && { reference: markedRemark(asked.id, asked.note) }) });
    } catch (failure) {
      setError(failure?.message || String(failure));
      setBusy(false);
    } finally {
      sending.current = false;
    }
  }
  return (
    <Modal title="Initiate Loan Closure" subtitle="These two documents are final: the checker sees them as they are, and the customer is emailed them once the closure is done." onClose={() => !busy && onClose()} wide="full">
      <div className="modal-body closure-review">
        <div className="tabs sub" role="tablist" aria-label="Closure Documents">
          {DOCUMENTS.map((d) => (
            <button type="button" key={d.key} role="tab" aria-selected={which === d.key} className={which === d.key ? "active" : ""} onClick={() => setWhich(d.key)}>
              {d.title}
            </button>
          ))}
        </div>
        {shown && <iframe className="memo-frame" title={shown.title} src={shown.url} />}
        {error && (
          <small className="remarks-error" role="alert">
            Not sent: {error}
          </small>
        )}
      </div>
      <footer className="modal-foot">
        <Button type="button" secondary onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" loading={busy} onClick={send}>
          {busy ? "Sending…" : "Send to Checker"}
        </Button>
      </footer>
    </Modal>
  );
}

/* The maker's button, and the notice when the customer is owed an excess (no button then):
   what `eligibility` (closureEligibility) says. */
export function ClosureOffer({ p, eligibility }) {
  const [open, setOpen] = useState(false);
  if (eligibility.notice)
    return (
      <span className="form-waiting" role="status">
        {eligibility.notice}
      </span>
    );
  if (!eligibility.canInitiate) return null;
  return (
    <>
      <Button secondary onClick={() => setOpen(true)}>
        Initiate Closure
      </Button>
      {open && <InitiateDialog p={p} onClose={() => setOpen(false)} />}
    </>
  );
}

/* The maker's Initiate closure: offered once the server's check shows no dues. */
export function InitiateClosure({ p, closure }) {
  const check = useClosureCheck(p, closure);
  return <ClosureOffer p={p} eligibility={closureEligibility(p, check, closure)} />;
}

/* The checker's Reject, Pushback and Approve on a closure waiting for the decision, in his order. */
export function ClosureDecision({ closure }) {
  const { form, act } = useWorkspace();
  const [approving, setApproving] = useState(false);
  if (closure?.status !== CLOSURE_STATUS.pending) return null;
  // Remarks are asked only where the checker turns the closure down (human, 2026-11-17): Reject and Pushback.
  const decide = (title, decision, field) => () =>
    form(title, "closureDecide", [field], {}, { id: closure.id, proposalId: closure.proposalId, decision }, undefined, undefined, undefined, undefined, "narrow");
  // An Approve asks for nothing: it is sent at once (a refusal is shown by the app's error notice).
  const approve = async () => {
    setApproving(true);
    try {
      await act("closureDecide", { id: closure.id, proposalId: closure.proposalId, decision: "Approve" });
    } catch {
      setApproving(false);
    }
  };
  return (
    <>
      <Button secondary danger onClick={decide("Reject Loan Closure", "Reject", remarks("reference", "Rejection Remarks"))}>
        Reject
      </Button>
      <Button warning onClick={decide("Pushback", "Pushback", remarks("reference", "Pushback Remarks"))}>
        Pushback
      </Button>
      <Button loading={approving} onClick={approve}>
        Approve
      </Button>
    </>
  );
}

/* The two documents, previewed in place (the checker sees them where he decides) with a switch between
   them and Download. Final: what the customer is emailed. */
export function ClosureDocuments({ p, closure }) {
  const { customer } = useWorkspace();
  const docs = useDocumentUrls(p, closure, customer(p.customerId)?.name || p.partnerDesc);
  const [which, setWhich] = useState(DOCUMENTS[0].key);
  const shown = docs.find((d) => d.key === which);
  return (
    <div className="closure-inline">
      <div className="tabs sub" role="tablist" aria-label="Closure Documents">
        {DOCUMENTS.map((d) => (
          <button type="button" key={d.key} role="tab" aria-selected={which === d.key} className={which === d.key ? "active" : ""} onClick={() => setWhich(d.key)}>
            {d.title}
          </button>
        ))}
      </div>
      {shown && <iframe className="closure-inline-frame" title={shown.title} src={shown.url} />}
      <div className="closure-inline-foot">
        <span className="muted">Final: as the customer is emailed them.</span>
        <Button type="button" secondary disabled={!shown} onClick={() => savePdf(shown.url, shown.name)}>
          <Download size={14} />
          Download
        </Button>
      </div>
    </div>
  );
}

/* The steps after the approval, each with its state and what the server said of it. */
export function ClosureSteps({ closure }) {
  const approved = !!closure.approvedBy || [CLOSURE_STATUS.running, CLOSURE_STATUS.completed].includes(closure.status);
  return (
    <ol className="closure-steps" aria-label="Closure Steps">
      {CLOSURE_STEPS.map((s, i) => {
        const step = stepOf(closure, s.key);
        const note = noteOf(step);
        return (
          <li key={s.key}>
            <span className="closure-step-no">{i + 1}</span>
            <span className="closure-step-body">
              <b>{s.title}</b>
              <small className="muted">{note || s.hint}</small>
            </span>
            <Badge tone={approved ? stepTone(step.status) : "grey"}>{approved ? step.status : "Awaiting Approval"}</Badge>
          </li>
        );
      })}
    </ol>
  );
}

/* The sale deal made against each security of the closure, to unpledge it (human, 2026-11-17): the TRM
   sale transaction number (blank until posted), its state, and what SAP said when it failed. */
export function ClosureSales({ p, closure }) {
  const held = p.collateralLines || [];
  const rows = (closure.lines || []).map((l) => {
    const c = held.find((x) => String(x.securityClass ?? "").trim() === l.securityClass);
    return { ...l, name: c?.name || l.securityClass, state: l.saleTransaction ? "Done" : l.status };
  });
  const sim = rows.some((r) => /^SIM/.test(r.saleTransaction || ""));
  return (
    <>
      <Table
        name="Sale Transactions"
        plain
        showSearch={false}
        grouping={false}
        rows={rows}
        rowKey={(r) => r.lineNo}
        emptyMessage="No securities on this closure."
        cols={[
          { key: "name", label: "Security", render: (r) => <b>{r.name}</b> },
          { key: "isin", label: "ISIN" },
          { key: "quantity", label: "Quantity", render: (r) => num(r.quantity) },
          { key: "saleTransaction", label: "Sale Transaction", render: (r) => r.saleTransaction || "Not posted yet" },
          { key: "state", label: "Sale", render: (r) => <Badge tone={stepTone(r.state)}>{r.state}</Badge> },
          { key: "note", label: "Note", render: (r) => r.note || "" },
        ]}
      />
      {sim && <p className="panel-note">Numbers starting SIM are simulated: no sale deal was posted to SAP.</p>}
    </>
  );
}

/* The "Loan Closure" tab's content. */
export function ClosureSection({ p, closure }) {
  return (
    <>
      {details(
        [
          ["Status", <Badge tone={closureTone(closure.status)}>{closure.status}</Badge>],
          ["Progress", closure.status === CLOSURE_STATUS.running && closureProgress(closure)],
          ["Initiated", closure.initiatedOn && `${date(closure.initiatedOn)}${closure.initiatedBy ? ` by ${closure.initiatedBy}` : ""}`],
          ["Approved", closure.approvedOn && `${date(closure.approvedOn)}${closure.approvedBy ? ` by ${closure.approvedBy}` : ""}`],
          ["Remarks", closure.remarks],
        ],
        "Closure",
      )}
      {section("Steps", <ClosureSteps closure={closure} />)}
      {section("Sale Transactions", <ClosureSales p={p} closure={closure} />)}
      {section("Documents", <ClosureDocuments p={p} closure={closure} />)}
      {section("Pushbacks", <PushbackLog type="CLOSURE" id={closure.id} />)}
    </>
  );
}

/* The maker's Resubmit of a closure the checker pushed back, with a note on what was corrected (closureResubmit). */
export function ClosureResubmit({ closure }) {
  const { form } = useWorkspace();
  if (closure?.status !== CLOSURE_STATUS.returned) return null;
  return (
    <Button
      onClick={() =>
        form("Resubmit Loan Closure", "closureResubmit", [remarks("reference", "What was corrected")], {}, { id: closure.id, proposalId: closure.proposalId }, undefined, undefined, undefined, undefined, "narrow")
      }
    >
      Resubmit
    </Button>
  );
}
