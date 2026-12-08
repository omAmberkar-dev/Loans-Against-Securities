/*
 * Refund requests (human, 2026-11-17): the maker's requests to refund a receipt's excess, and the
 * checker's decision on them. Shown on the maker's Prepayment → Refund tab (read only) and on the
 * checker's Refund Approval (Approve / Reject).
 *
 *   Approve   claims the request (Pending → Approving, four eyes on the server), refunds in SAP and
 *             e-mails the customer the Refund Details (POST /api/sap/receipt-refund, run in this tab),
 *             then finishes it: Approved, or back to Pending with SAP's reason when SAP refused
 *   Reject    a reason of 10 characters or more; nothing is refunded, nothing mailed
 */
import React, { useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import { actOnPortalRefund, claimRefund, finishRefund, getCustomerDetails, getRefundRequests, refundReceipt, rejectRefund } from "../../api/endpoints.js";
import { FiDocumentLink, refundDocuments } from "./FiDocument.jsx";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Panel } from "../../components/Panel.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useHotspots } from "./Prepayment.jsx";
import { Table } from "../../components/Table.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import "./collections.css";
import { date, dateTime, num } from "../../utils/format.js";

const STATUS_TONE = { Requested: "blue", Pending: "amber", Approving: "amber", Approved: "green", Rejected: "red", Declined: "red" };
/* The refunds still in flight: a receipt with one takes no other. Requested is the customer's, waiting for a maker. */
export const OPEN_REFUND_STATUSES = ["Requested", "Pending", "Approving"];
/* Raised by a customer in the portal (a maker's own request has no source, or "maker"). */
export const fromPortal = (r) => r.source === "customer";
/* A request's receipts (a request saved before lines existed is one receipt). */
export const linesOf = (r) => (Array.isArray(r.lines) ? r.lines : [{ receiptId: r.receiptId, amount: r.amount, receipt: r.receipt || {} }]);
const customerOf = (r) => r.customer || linesOf(r)[0]?.receipt?.customer || "";
const customerNameOf = (r) => r.customerName || linesOf(r)[0]?.receipt?.customerName || "";
const receiptsText = (r) => {
  // A request read from SAP (T055) carries the receipt id ("9990/10000115") but no receipt details: its last part is the number.
  const nos = linesOf(r).map((l) => l.receipt?.srNo || String(l.receiptId || "").split(/[/-]/).pop()).filter(Boolean);
  return nos.length === 1 ? `receipt ${nos[0]}` : `receipts ${nos.join(", ")}`;
};
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);

/* `companyCode` ("" for every company code); `checker`: Approve / Reject on pending requests; `maker`: Forward to checker / Decline on a customer's Requested ones; `reloadKey`: read again when it changes;
   `onChange()`: after a decision (the receipts' balances changed). */
/* `statuses`: the statuses shown (the Refund page's sub-tabs: Yet to Refund, Refunded); `title`, `subtitle`. */
/* `receiptsLabel`: the Receipts column's header ("Receipt ID" on the refund tabs; "Receipt Count" on Yet to Refund). */
export function RefundRequests({ companyCode, checker = false, maker = false, reloadKey = 0, onChange = () => {}, onLoaded = () => {}, statuses = null, title = "", subtitle = "", receiptsLabel = "Receipt ID" }) {
  const [list, setList] = useState({ requests: null, error: "" });
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [declining, setDeclining] = useState(null);
  const [returning, setReturning] = useState(null);
  // A request opened in its pop-up (a row clicked).
  const [viewing, setViewing] = useState(null);
  const hot = useHotspots();
  async function load() {
    try {
      const r = await getRefundRequests(companyCode);
      setList({ requests: r.requests || [], error: "" });
      onLoaded(r.requests || []);
    } catch (e) {
      setList({ requests: [], error: e.message || String(e) });
    }
  }
  useEffect(() => {
    load();
  }, [companyCode, reloadKey]);

  async function approve(r) {
    setBusy(r.id);
    setNote(null);
    try {
      await claimRefund(r.id);
    } catch (e) {
      setBusy("");
      setNote({ error: e.message || String(e) });
      return load();
    }
    try {
      const lines = linesOf(r);
      const result = await refundReceipt({
        companyCode: r.companyCode,
        asOf: r.asOf,
        requestId: r.id,
        lines: lines.map((l) => ({ receiptId: l.receiptId, amount: l.amount })),
        skip: r.doneReceipts || [],
        receipts: lines,
        customer: customerOf(r),
        customerName: customerNameOf(r),
      });
      if (result.ok === false) {
        // SAP refused a receipt: those before it are refunded (done), the request waits for another try.
        await finishRefund({ id: r.id, ok: false, error: result.error, done: result.done }).catch(() => {});
        setNote({ error: `The refund of ${receiptsText(r)} was not finished: ${result.error}` });
        onChange();
      } else {
        await finishRefund({ id: r.id, ok: true, result, done: result.done });
        setNote({ message: result.message });
        onChange();
      }
    } catch (e) {
      const error = e.message || String(e);
      await finishRefund({ id: r.id, ok: false, error }).catch(() => {});
      setNote({ error: `The refund of ${receiptsText(r)} was not approved: ${error}` });
    } finally {
      setBusy("");
      load();
    }
  }
  async function reject(remarks) {
    const r = rejecting;
    setRejecting(null);
    setBusy(r.id);
    setNote(null);
    try {
      await rejectRefund(r.id, remarks);
      setNote({ message: `The refund of ${receiptsText(r)} was rejected; the customer is not refunded.` });
    } catch (e) {
      setNote({ error: e.message || String(e) });
    } finally {
      setBusy("");
      load();
    }
  }

  async function forward(r) {
    setBusy(r.id);
    setNote(null);
    try {
      await actOnPortalRefund(r.id, { action: "forward" });
      setNote({ message: `The customer's refund of ${receiptsText(r)} was sent to the checker.` });
      onChange();
    } catch (e) {
      setNote({ error: e.message || String(e) });
    } finally {
      setBusy("");
      load();
    }
  }
  // The maker's pushback to the customer: logged in SAP, the customer corrects and resubmits it (portal-refunds.mjs).
  async function returnToCustomer(remark) {
    const r = returning;
    await actOnPortalRefund(r.id, { action: "return", remark });
    setReturning(null);
    setNote({ message: `The customer's refund of ${receiptsText(r)} was returned to them for correction; they see your remark.` });
    onChange();
    load();
  }
  async function decline(remark) {
    const r = declining;
    await actOnPortalRefund(r.id, { action: "decline", remark });
    setDeclining(null);
    setNote({ message: `The customer's refund of ${receiptsText(r)} was declined; the customer sees the reason.` });
    onChange();
    load();
  }

  const cols = [
    ...(checker || maker
      ? [
          {
            key: "action",
            label: "Action",
            render: (r) =>
              maker && r.status === "Requested" ? (
                <span className="rr-actions" onClick={(e) => e.stopPropagation()}>
                  <Button small onClick={() => forward(r)} loading={busy === r.id} disabled={!!busy}>
                    Forward to checker
                  </Button>
                  <Button small secondary onClick={() => setReturning(r)} disabled={!!busy}>
                    Return to customer
                  </Button>
                  <Button small secondary onClick={() => setDeclining(r)} disabled={!!busy}>
                    Decline
                  </Button>
                </span>
              ) : checker && r.status === "Pending" ? (
                <span className="rr-actions" onClick={(e) => e.stopPropagation()}>
                  <Button small onClick={() => approve(r)} loading={busy === r.id} disabled={!!busy}>
                    Approve
                  </Button>
                  <Button small secondary onClick={() => setRejecting(r)} disabled={!!busy}>
                    Reject
                  </Button>
                </span>
              ) : (
                ""
              ),
            export: () => "",
          },
        ]
      : []),
    { key: "status", label: "Status", render: (r) => <StatusBadge tone={STATUS_TONE[r.status]}>{r.status}</StatusBadge>, export: (r) => r.status },
    // Customer No. and Sanction No. open their records, as on Yet to Refund (human, 2026-11-17).
    // Where the request came from: a customer in the portal, or a LAS maker.
    {
      key: "source",
      label: "Source",
      render: (r) => (fromPortal(r) ? <StatusBadge tone="blue">From the portal</StatusBadge> : "LAS"),
      export: (r) => (fromPortal(r) ? "From the portal" : "LAS"),
    },
    { key: "customer", label: "Customer No.", render: (r) => hot.customer(customerOf(r)), export: (r) => customerOf(r) },
    { key: "customerName", label: "Customer Name", render: (r) => dash(customerNameOf(r)), export: (r) => customerNameOf(r) },
    {
      key: "receipts",
      label: receiptsLabel,
      // Each receipt with its own refund, one per line.
      render: (r) => (
        <span className="rr-receipts">
          {linesOf(r).map((l) => (
            <span key={l.receiptId}>
              {/* The receipt number opens this refund's details (both the maker's and the checker's list). */}
              <button
                type="button"
                className="text-button pp-link"
                onClick={(e) => {
                  e.stopPropagation();
                  setViewing(r);
                }}
              >
                <b>{dash(l.receipt?.srNo)}</b>
              </button>
              {(r.doneReceipts || []).includes(l.receiptId) && r.status !== "Approved" ? " · refunded" : ""}
            </span>
          ))}
        </span>
      ),
      export: (r) => linesOf(r).map((l) => `${l.receipt?.srNo}:${l.amount}`).join(", "),
    },
    {
      key: "sanctionNo",
      label: "Sanction No.",
      render: (r) => {
        const nos = [...new Set(linesOf(r).map((l) => l.receipt?.sanctionNo).filter(Boolean))];
        return nos.length ? nos.map((no, i) => <React.Fragment key={no}>{i ? ", " : ""}{hot.sanction(r.companyCode, no)}</React.Fragment>) : "—";
      },
      export: (r) => [...new Set(linesOf(r).map((l) => l.receipt?.sanctionNo).filter(Boolean))].join(", "),
    },
    { key: "amount", label: "Total Refund (₹)", numeric: true, render: (r) => num(r.amount), export: (r) => r.amount },
    // The refund's FI documents in SAP, each opening the document as SAP holds it (human, 2026-11-17).
    ...((statuses || []).includes("Approved")
      ? [
          {
            key: "fiDocument",
            label: "FI Document",
            render: (r) => {
              const docs = refundDocuments(r);
              return docs.length ? (
                <span className="rr-receipts" onClick={(e) => e.stopPropagation()}>
                  {docs.map((d) => (
                    <FiDocumentLink key={d} companyCode={r.companyCode} value={d} />
                  ))}
                </span>
              ) : (
                "—"
              );
            },
            export: (r) => refundDocuments(r).join(", "),
          },
        ]
      : []),
    { key: "requestedAt", label: "Requested At", render: (r) => dash(r.requestedAt ? dateTime(r.requestedAt) : ""), export: (r) => r.requestedAt || "" },
    { key: "requestedBy", label: "Requested By", render: (r) => dash(r.requestedBy), export: (r) => r.requestedBy },
    // What the customer wrote with a request from the portal.
    ...((statuses || []).includes("Requested") ? [{ key: "note", label: "Note", render: (r) => dash(r.note), export: (r) => r.note || "" }] : []),
    {
      key: "decided",
      label: "Decision",
      render: (r) =>
        r.status === "Approved"
          ? r.approvedBy
          : r.status === "Rejected"
            ? `${r.rejectedBy}: ${r.remarks}`
            : r.status === "Declined"
              ? `${r.declinedBy}: ${r.remarks}`
              : r.lastError
              ? `Last try failed: ${r.lastError}`
              : "—",
    },
  ];
  return (
    <Panel
      className="rc-card"
      title={title || (checker ? "Refund Approval" : "Refund Requests")}
      subtitle={
        subtitle ||
        (checker
          ? "Refunds the makers asked for. Approve refunds each receipt's excess in SAP and e-mails the customer the Refund Details; Reject needs a reason."
          : "Your refund requests: the customer is refunded and e-mailed only once a checker approves.")
      }
      action={
        <Button secondary small onClick={load}>
          Refresh
        </Button>
      }
    >
      {note?.message && (
        <p className="notice info" role="status">
          {note.message}
        </p>
      )}
      {(note?.error || list.error) && (
        <p className="rc-err" role="alert">
          {note?.error || list.error}
        </p>
      )}
      {/* The first read: the table's shape, not an empty table. */}
      {list.requests === null ? (
        <Skeleton variant="table" rows={5} cols={7} label="Reading the refund requests" />
      ) : (
        <Table cols={cols} rows={(list.requests || []).filter((r) => !statuses || statuses.includes(r.status))} name="Refund requests" onRow={(r) => setViewing(r)} />
      )}
      {viewing && (
        <RefundView
          request={viewing}
          checker={checker}
          maker={maker}
          busy={busy === viewing.id}
          onClose={() => setViewing(null)}
          onForward={() => (setViewing(null), forward(viewing))}
          onDecline={() => (setViewing(null), setDeclining(viewing))}
          onApprove={() => (setViewing(null), approve(viewing))}
          onReject={() => (setViewing(null), setRejecting(viewing))}
        />
      )}
      {returning && (
        <RemarksDialog
          kind="pushback"
          title="Return to customer"
          record={`the customer's refund of ${receiptsText(returning)}`}
          label="Remarks for the customer (they see them)"
          placeholder="What the customer should correct before resubmitting."
          minLength={10}
          maxLength={500}
          onClose={() => setReturning(null)}
          onSubmit={returnToCustomer}
        />
      )}
      {declining && (
        <RemarksDialog
          kind="reject"
          title="Decline"
          record={`the customer's refund of ${receiptsText(declining)}`}
          label="Reason for declining (the customer sees it)"
          onClose={() => setDeclining(null)}
          onSubmit={decline}
        />
      )}
      {rejecting && (
        <RemarksDialog
          kind="reject"
          record={`the refund of ${receiptsText(rejecting)}`}
          label="Reason for rejecting"
          minLength={10}
          onClose={() => setRejecting(null)}
          onSubmit={reject}
        />
      )}
    </Panel>
  );
}

/* The customer as SAP holds the business partner, read once per pop-up: { loading } → details | { error }. */
export function useCustomerDetails(partner) {
  const [customer, setCustomer] = useState({ loading: true });
  useEffect(() => {
    if (!partner) return setCustomer({});
    let live = true;
    setCustomer({ loading: true });
    getCustomerDetails(partner).then(
      (c) => live && setCustomer(c),
      (e) => live && setCustomer({ error: e.message || String(e) }),
    );
    return () => {
      live = false;
    };
  }, [partner]);
  return customer;
}

/* The refund pop-ups' customer card (human, 2026-11-17: "make that UI popup look good"): the organization
   logo (human, 2026-11-19: the common building icon in place of the initial, sized to fill the card), the
   name, its numbers as tags, and its e-mail and address from SAP. */
export function RefundCustomerCard({ customerNo, customerName, companyCode, customer }) {
  const name = customer.name || customerName;
  const address = [customer.address, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ");
  return (
    <>
      <section className="rf-customer" aria-label="Customer">
        <div className="rf-avatar" aria-hidden="true">
          <Building2 size={26} strokeWidth={1.75} />
        </div>
        <div className="rf-who">
          <h3>{name || "—"}</h3>
          <div className="rf-tags">
            <span className="rf-tag">Customer {dash(customerNo)}</span>
            {companyCode && <span className="rf-tag">Co. Code {companyCode}</span>}
            {customer.gstin && <span className="rf-tag">GSTIN {customer.gstin}</span>}
          </div>
        </div>
        <dl className="rf-contact">
          <div>
            <dt>E-mail</dt>
            <dd>{customer.loading ? "Reading SAP…" : dash(customer.email)}</dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>{customer.loading ? "…" : dash(address)}</dd>
          </div>
        </dl>
      </section>
      {customer.error && <p className="rc-err">The customer's details could not be read from SAP: {customer.error}</p>}
    </>
  );
}

/* A refund request in the same pop-up as the maker's Refund (human, 2026-11-17: "have a similar kind of
   pop ups for the other too"): the customer's card, the summary, the receipts as a tree (read only), its
   history; a checker's Approve and Reject on a pending one. */
function RefundView({ request: r, checker, maker = false, busy, onClose, onApprove, onReject, onForward = () => {}, onDecline = () => {} }) {
  const customerNo = customerOf(r);
  const customer = useCustomerDetails(customerNo);
  const lines = linesOf(r);
  const done = new Set(r.doneReceipts || []);
  const sum = (k) => lines.reduce((t, l) => t + (Number(l.receipt?.[k]) || 0), 0) / 100;
  return (
    <Modal wide title="Refund" onClose={onClose}>
      <div className="modal-body rf-body">
        <RefundCustomerCard customerNo={customerNo} customerName={customerNameOf(r)} companyCode={r.companyCode} customer={customer} />
        <div className="rf-summary" aria-label="Refund summary">
          <div>
            <span>Status</span>
            <b>
              <StatusBadge tone={STATUS_TONE[r.status]}>{r.status}</StatusBadge>
            </b>
          </div>
          <div>
            <span>Receipts</span>
            <b>{lines.length}</b>
          </div>
          <div className="rf-total">
            <span>Refund Amount</span>
            <b>₹ {num(r.amount)}</b>
          </div>
        </div>
        {fromPortal(r) && (
          <p className="notice info" role="note">
            Requested by the customer in the portal{r.note ? `: ${r.note}` : "."}
          </p>
        )}
        {r.status === "Declined" && r.remarks && (
          <p className="notice amber" role="note">
            Declined by {r.declinedBy}: {r.remarks}
          </p>
        )}
        {r.status === "Rejected" && r.remarks && (
          <p className="notice amber" role="note">
            Rejected by {r.rejectedBy}: {r.remarks}
          </p>
        )}
        {r.lastError && r.status !== "Approved" && (
          <p className="rc-err" role="alert">
            The last approval did not finish: {r.lastError}
          </p>
        )}
        <div className="rf-tree" role="tree" aria-label="The receipts refunded">
          <div className="rf-row rf-view rf-head">
            <span>Receipt</span>
            <span>Sanction / Disbursement</span>
            <span className="num">Receipt Amount</span>
            <span className="num">Kept for Dues</span>
            <span className="num">Excess</span>
            <span className="num">Refund Amount (₹)</span>
          </div>
          <div className="rf-row rf-view rf-root" role="treeitem" aria-expanded="true">
            <span>
              <b>{customerNameOf(r) || customerNo}</b> <small className="muted">{lines.length} receipt{lines.length === 1 ? "" : "s"}</small>
            </span>
            <span />
            <span className="num">{num(sum("amount"))}</span>
            <span className="num">{num(sum("dues"))}</span>
            <span className="num">{num(sum("remaining"))}</span>
            <span className="num">
              <b>{num(r.amount)}</b>
            </span>
          </div>
          {lines.map((l) => (
            <div key={l.receiptId} className="rf-row rf-view rf-leaf" role="treeitem">
              <span>
                <b>{dash(l.receipt?.srNo)}</b> <small className="muted">{date(l.receipt?.date)}{l.receipt?.utrNo ? ` · UTR ${l.receipt.utrNo}` : ""}</small>
                {done.has(l.receiptId) && r.status !== "Approved" && <small className="rf-wait rf-ok">Refunded in SAP</small>}
              </span>
              <span>
                {dash(l.receipt?.sanctionNo)} / {dash(l.receipt?.disbursementNo)}
              </span>
              <span className="num">{num((l.receipt?.amount || 0) / 100)}</span>
              <span className="num">{num((l.receipt?.dues || 0) / 100)}</span>
              <span className="num">{num((l.receipt?.remaining || 0) / 100)}</span>
              <span className="num">
                <b>{num(l.amount)}</b>
              </span>
            </div>
          ))}
        </div>
        {/* Who did what. */}
        <ol className="rf-history" aria-label="History">
          {(r.history || []).map((h, i) => (
            <li key={i}>
              <b>{h.action}</b> · {h.by} · {dateTime(h.at)}
              {h.note ? <small>{h.note}</small> : null}
            </li>
          ))}
        </ol>
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        {maker && r.status === "Requested" && (
          <div className="button-row">
            <Button secondary onClick={onDecline} disabled={busy}>
              Decline
            </Button>
            <Button onClick={onForward} loading={busy}>
              Forward to checker
            </Button>
          </div>
        )}
        {checker && r.status === "Pending" && (
          <div className="button-row">
            <Button secondary onClick={onReject} disabled={busy}>
              Reject
            </Button>
            <Button onClick={onApprove} loading={busy}>
              Approve
            </Button>
          </div>
        )}
      </footer>
    </Modal>
  );
}
