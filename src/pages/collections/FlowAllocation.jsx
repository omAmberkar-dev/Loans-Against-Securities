/*
 * The checker's allocation of approved receipts against the dues (human, 2026-10-14): the
 * first screen of the Allocations page (Allocate Dues), and the same screen opened from
 * a receipt's Allocate (Receipts to be Allocated, CheckerAllocationsTab.jsx).
 *
 *   Filters    Disbursement No., Customer No., Sanction No., Receipt No. (optional, together)
 *              and the Month & Year (required: the dues falling due in it); empty on
 *              landing. The dropdowns offer the disbursements that have a TRM deal (each
 *              with its sanction and customer) and the receipts with an amount left, and
 *              keep each other consistent: a disbursement fills its sanction and customer,
 *              a receipt its T007 customer, sanction and disbursement. The Disbursement No.
 *              is the link: T007 DisbursementNo = T008 ZdisburseRfha (allocation.mjs).
 *              Apply Filters reads SAP's T008 (GET /api/sap/allocation-dues); nothing is
 *              shown before it. A month with nothing due offers the next months that have.
 *   Dues       one row per disbursement and due date in the month: its total and what
 *              remains.
 *   Flows      selecting a due slides its flows in from the right, with the receipt to
 *              allocate from: the approved receipts with an amount left linked to the due
 *              (receiptLinked: customer, and its disbursement and sanction when named);
 *              the filter's receipt, or the only one, chosen already. Each flow
 *              takes an amount and Allocate (flowAllocate, checker-only on the server).
 *
 * Every figure is SAP's as read: after an allocation the dues and the receipts are read
 * again, so the next allocation is checked against the latest balances. The amount
 * checks here only explain; the server repeats them against SAP before it writes.
 */
import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { getAllocationDues } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import { amountProblem, paise, receiptLinked } from "./allocationAmount.js";
import { RECEIPT_STATUS } from "./receiptCodes.js";
import "./collections.css";

const dash = (v) => v || "—";
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const EMPTY = { receipt: "", customer: "", sanction: "", disbursement: "", month: "" };

/* One flow in the panel: its figures, an amount and Allocate. */
function FlowCard({ flow, receiptLeft, noReceipt, busy, onAllocate }) {
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setAmount("");
    setTouched(false);
    setError("");
  }, [flow.id, flow.remaining]);
  const problem = noReceipt ? "Select the receipt to allocate from." : amountProblem(amount, flow.remaining, receiptLeft);
  const open = flow.eligible && paise(flow.remaining) > 0;
  async function submit(e) {
    e.preventDefault();
    setTouched(true);
    if (problem) return;
    setError("");
    try {
      await onAllocate(flow, amount.trim().replace(/,/g, ""));
    } catch (x) {
      setError(x.message);
    }
  }
  return (
    <form className="rc-flow" onSubmit={submit} noValidate aria-label={`Flow ${flow.sequence} ${flow.flowName || flow.flowType}`}>
      <div className="rc-flow-head">
        <div>
          <strong>{flow.flowName || flow.flowType}</strong>
          <span className="rc-sub">
            Flow {flow.sequence} · Type {flow.flowType} · {date(flow.flowDate)}
          </span>
        </div>
        <Badge>{flow.status}</Badge>
      </div>
      <dl className="rc-flow-figures">
        <div>
          <dt>Original (₹)</dt>
          <dd>{num(flow.amount)}</dd>
        </div>
        <div>
          <dt>Last allocated (₹)</dt>
          <dd>
            {flow.lastAllocated ? num(flow.lastAllocated) : "—"}
            {flow.lastReceiptNo && <span className="rc-sub">Receipt {flow.lastReceiptNo}{flow.lastAllocatedOn ? ` · ${date(flow.lastAllocatedOn)}` : ""}</span>}
          </dd>
        </div>
        <div>
          <dt>Remaining (₹)</dt>
          <dd className="rc-flow-left">{num(flow.remaining)}</dd>
        </div>
      </dl>
      {open ? (
        <div className="rc-flow-act">
          <label className="field">
            <span>Amount to allocate (₹)</span>
            <input
              aria-label={`Amount for flow ${flow.sequence}`}
              inputMode="decimal"
              value={amount}
              placeholder={`Up to ${num(noReceipt ? flow.remaining : Math.min(flow.remaining, receiptLeft))}`}
              aria-invalid={touched && !!problem}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => amount && setTouched(true)}
              disabled={busy}
            />
          </label>
          <Button type="submit" disabled={busy || noReceipt || paise(receiptLeft) <= 0}>
            {busy ? "Allocating…" : "Allocate"}
          </Button>
        </div>
      ) : null}
      {touched && problem && open && <p className="rc-err">{problem}</p>}
      {error && (
        <p className="rc-err" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/* What remains of a receipt to allocate (SAP's ZbAmt once allocation began). */
const leftOf = (r) => r.remaining ?? r.amount;
/* "2026-11" → "Nov 2026". */
const monthLabel = (m) =>
  /^\d{4}-\d{2}$/.test(m || "") ? new Date(`${m}-01T00:00:00Z`).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }) : m;

/*
 * The disbursements the dues are fetched by, each with its sanction and customer: every
 * approved drawdown's TRM deal (LasDrawdown TransactionNo = T008 ZdisburseRfha), and any
 * other disbursement a receipt names (T007 DisbursementNo).
 */
function disbursementLinks(data) {
  const links = new Map();
  for (const r of data.requests.filter((x) => x.type === "Drawdown" && x.sapInstrument?.number)) {
    const p = data.proposals.find((x) => x.id === r.proposalId);
    const deal = unpadded(r.sapInstrument.number);
    links.set(deal, { deal, sanction: unpadded(p?.sanctionNo), customer: unpadded(p?.partner), customerName: p?.partnerDesc || "", amount: r.amount });
  }
  for (const r of data.receipts) {
    const deal = unpadded(r.disbursementNo);
    if (deal && !links.has(deal)) links.set(deal, { deal, sanction: unpadded(r.sanctionNo), customer: unpadded(r.customerCode), customerName: r.customerName || "" });
  }
  return [...links.values()].sort((a, b) => a.deal.localeCompare(b.deal));
}
/* A receipt fits the filters: its customer, and its sanction and disbursement when it names them. */
const receiptFits = (r, f) =>
  (!f.customer || unpadded(r.customerCode) === f.customer) &&
  (!f.sanction || !unpadded(r.sanctionNo) || unpadded(r.sanctionNo) === f.sanction) &&
  (!f.disbursement || !unpadded(r.disbursementNo) || unpadded(r.disbursementNo) === f.disbursement);

export function FlowAllocation({ receiptId = "", onBack }) {
  const { act, busy, data } = useWorkspace();
  // The receipts that can still be allocated: approved, with an amount left (T007).
  const open = data.receipts.filter((r) => r.status === RECEIPT_STATUS.approved && paise(leftOf(r)) > 0);
  const links = disbursementLinks(data);
  const fromReceipt = (r) => ({ receipt: r.id, customer: unpadded(r.customerCode), sanction: unpadded(r.sanctionNo), disbursement: unpadded(r.disbursementNo) });
  const from = receiptId ? data.receipts.find((r) => r.id === receiptId) : undefined;
  const [f, setF] = useState(() => (from ? { ...EMPTY, ...fromReceipt(from) } : EMPTY));
  const [applied, setApplied] = useState(null);
  const [dues, setDues] = useState({ rows: [] });
  const [selected, setSelected] = useState("");
  const [chosen, setChosen] = useState(receiptId);
  const [monthMissing, setMonthMissing] = useState(false);
  // An allocation at SAP now: a second click before the screen re-renders sends nothing.
  const sending = useRef(false);

  /* The filters, kept consistent with each other: a disbursement fills its sanction and
     customer; a sanction its customer; a customer or sanction that no longer fits clears
     the narrower choices; a receipt that no longer fits is dropped. */
  function change(next) {
    const link = links.find((l) => l.deal === next.disbursement);
    if (link) Object.assign(next, { sanction: link.sanction || next.sanction, customer: link.customer || next.customer });
    else if (next.sanction) {
      const ofSanction = links.find((l) => l.sanction === next.sanction);
      if (ofSanction) next.customer = ofSanction.customer;
    }
    if (next.disbursement && !links.some((l) => l.deal === next.disbursement && (!next.sanction || l.sanction === next.sanction) && (!next.customer || l.customer === next.customer)))
      next.disbursement = "";
    if (next.sanction && !links.some((l) => l.sanction === next.sanction && (!next.customer || l.customer === next.customer))) next.sanction = "";
    const r = open.find((x) => x.id === next.receipt);
    if (r && !receiptFits(r, next)) next.receipt = "";
    setF(next);
  }
  const choose = (k) => (e) => change({ ...f, [k]: e.target.value, ...(k === "customer" && { sanction: "", disbursement: "" }), ...(k === "sanction" && { disbursement: "" }) });
  /* A receipt fills its customer, sanction and disbursement from its T007 row. */
  function pickReceipt(e) {
    const r = open.find((x) => x.id === e.target.value);
    change(r ? { ...f, ...fromReceipt(r) } : { ...f, receipt: "" });
  }

  async function fetchDues(filters) {
    setDues((d) => ({ ...d, loading: true, error: "" }));
    try {
      const r = await getAllocationDues(filters);
      setDues({ rows: r.records || [], next: r.nextDueMonths || [] });
      return r.records || [];
    } catch (e) {
      setDues({ rows: [], error: e.message });
      return [];
    }
  }
  function apply(e, filters = f) {
    e?.preventDefault();
    if (!/^\d{4}-\d{2}$/.test(filters.month)) {
      setMonthMissing(true);
      return;
    }
    setMonthMissing(false);
    setSelected("");
    setApplied(filters);
    fetchDues(filters);
  }
  /* One of the next months with dues, picked from the hint: applied at once. */
  function goTo(month) {
    const next = { ...f, month };
    setF(next);
    apply(null, next);
  }
  function clear() {
    setF(EMPTY);
    setApplied(null);
    setSelected("");
    setMonthMissing(false);
    setDues({ rows: [] });
  }
  // A change to the filters closes the panel: it showed the previous result.
  useEffect(() => setSelected(""), [f.customer, f.sanction, f.disbursement, f.month]);

  /* The receipts a due can be paid from: those linked to it (receiptLinked). */
  const receiptsFor = (d) => (d ? open.filter((r) => receiptLinked(r, d)) : []);
  function openDue(d) {
    const options = receiptsFor(d);
    const wanted = applied?.receipt || receiptId;
    setSelected(d.id);
    setChosen(options.some((r) => r.id === wanted) ? wanted : options.length === 1 ? options[0].id : "");
  }
  const due = dues.rows.find((d) => d.id === selected);
  const options = receiptsFor(due);
  const receipt = options.find((r) => r.id === chosen);
  const receiptLeft = receipt ? leftOf(receipt) : 0;
  const picked = open.find((r) => r.id === f.receipt);

  // The dropdowns' choices, narrowed by the choices already made.
  const customers = [...new Map(links.map((l) => [l.customer, l])).values()].filter((l) => l.customer);
  const sanctions = [...new Set(links.filter((l) => l.sanction && (!f.customer || l.customer === f.customer)).map((l) => l.sanction))].sort();
  const disbursements = links.filter((l) => (!f.customer || l.customer === f.customer) && (!f.sanction || l.sanction === f.sanction));
  const receiptChoices = open.filter((r) => r.id === f.receipt || receiptFits(r, f));

  async function allocate(flow, amount) {
    if (sending.current || !receipt) return;
    sending.current = true;
    try {
      await act("flowAllocate", { receiptId: receipt.id, flow: flow.key, amount }, false);
    } finally {
      sending.current = false;
    }
    // The latest balances, as SAP now holds them.
    const rows = await fetchDues(applied);
    if (!rows.some((d) => d.id === selected)) setSelected("");
  }

  return (
    <>
      <Panel
        className="rc-card"
        title="Allocate dues"
        subtitle="The dues in SAP (T008) of a disbursement: a receipt's Disbursement No. (T007) links it to them. The month is required"
        action={
          onBack && (
            <Button type="button" secondary onClick={onBack}>
              Back to receipts
            </Button>
          )
        }
      >
        <form className="rc-criteria" onSubmit={apply} aria-label="Due filters" noValidate>
          <label className="field">
            <span>Disbursement No.</span>
            <select aria-label="Disbursement No." value={f.disbursement} onChange={choose("disbursement")}>
              <option value="">All disbursements</option>
              {disbursements.map((l) => (
                <option key={l.deal} value={l.deal}>
                  {`${l.deal}${l.sanction ? ` · Sanction ${l.sanction}` : ""}${l.amount ? ` · ₹ ${num(l.amount)}` : ""}`}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Customer No.</span>
            <select aria-label="Customer No." value={f.customer} onChange={choose("customer")}>
              <option value="">All customers</option>
              {customers.map((l) => (
                <option key={l.customer} value={l.customer}>
                  {l.customerName ? `${l.customer} · ${l.customerName}` : l.customer}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Sanction No.</span>
            <select aria-label="Sanction No." value={f.sanction} onChange={choose("sanction")}>
              <option value="">All sanctions</option>
              {sanctions.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Receipt No.</span>
            <select aria-label="Receipt No." value={picked ? f.receipt : ""} onChange={pickReceipt}>
              <option value="">Any receipt</option>
              {receiptChoices.map((r) => (
                <option key={r.id} value={r.id}>
                  {`${r.srNo || r.id} · ₹ ${num(leftOf(r))} left`}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              Month &amp; Year<em> *</em>
            </span>
            <input type="month" aria-label="Month" placeholder="YYYY-MM" value={f.month} onChange={(e) => setF((x) => ({ ...x, month: e.target.value }))} aria-invalid={monthMissing} required />
          </label>
          <div className="rc-criteria-actions rc-gap">
            <Button type="button" secondary onClick={clear}>
              Clear Filters
            </Button>
            <Button type="submit" disabled={dues.loading}>
              Apply Filters
            </Button>
          </div>
        </form>
        {picked && (
          <p className="panel-note rc-criteria-note">
            Receipt {picked.srNo || picked.id}: {picked.customerName || unpadded(picked.customerCode)} · ₹ {num(picked.amount)} received {date(picked.date)} · ₹ {num(leftOf(picked))} left to allocate
          </p>
        )}
        {!links.length && (
          <p className="panel-note rc-criteria-note">No disbursement in SAP has a TRM deal yet, so there is nothing to choose from.</p>
        )}
        {monthMissing && (
          <p className="rc-err rc-criteria-note" role="alert">
            Select the month and year to fetch the dues for.
          </p>
        )}
      </Panel>

      <Panel className="rc-card" title="Dues" subtitle="Dues in SAP falling due in the month, with what remains of each. Select one to allocate against its flows">
        {dues.loading ? (
          <small className="rc-busy">
            <Loader label="Loading dues" /> Loading dues from SAP…
          </small>
        ) : dues.error ? (
          <p className="rc-err rc-load-error" role="alert">
            The dues could not be loaded: {dues.error}{" "}
            <button type="button" className="text-button" onClick={() => fetchDues(applied)}>
              Retry
            </button>
          </p>
        ) : !applied ? (
          <p className="panel-note rc-empty-note">Select a month and Apply Filters to see the dues.</p>
        ) : (
          <>
            <Table
              cols={[
                {
                  key: "customer",
                  label: "Customer No. · Name",
                  render: (d) => (
                    <>
                      {d.customer}
                      <span className="rc-sub">{dash(d.customerName)}</span>
                    </>
                  ),
                  export: (d) => `${d.customer} ${d.customerName || ""}`.trim(),
                },
                {
                  key: "sanctionNo",
                  label: "Sanction No. · Name",
                  render: (d) => (
                    <>
                      {dash(d.sanctionNo)}
                      {d.sanctionName && <span className="rc-sub">{d.sanctionName}</span>}
                    </>
                  ),
                  export: (d) => `${d.sanctionNo || ""} ${d.sanctionName || ""}`.trim(),
                },
                { key: "deal", label: "Disbursement No." },
                { key: "dueDate", label: "Due Date", render: (d) => date(d.dueDate), export: (d) => date(d.dueDate) },
                { key: "totalAmount", label: "Total Due (₹)", numeric: true, render: (d) => num(d.totalAmount) },
                { key: "remaining", label: "Remaining (₹)", numeric: true, render: (d) => num(d.remaining) },
                { key: "status", label: "Status", render: (d) => <Badge>{d.status}</Badge> },
              ]}
              rows={dues.rows}
              name="Dues"
              onRow={openDue}
            />
            {dues.rows.length === 0 && (
              <div className="panel-note rc-empty-note">
                Nothing falls due in {monthLabel(applied.month)} for these filters
                {dues.next?.length ? (
                  <>
                    . Dues fall in:
                    <span className="rc-next-dates">
                      {dues.next.map((m) => (
                        <button key={m} type="button" className="rc-row-action" onClick={() => goTo(m)}>
                          {monthLabel(m)}
                        </button>
                      ))}
                    </span>
                  </>
                ) : (
                  ", nor in any later month."
                )}
              </div>
            )}
          </>
        )}
      </Panel>

      {due && (
        <>
          <div className="rc-drawer-shade" onClick={() => setSelected("")} />
          <aside className="rc-drawer" role="dialog" aria-label={`Flows of disbursement ${due.deal}`}>
            <header className="rc-drawer-head">
              <div>
                <h3>Disbursement {due.deal}</h3>
                <span className="rc-sub">
                  {due.customerName || due.customer}
                  {due.sanctionNo ? ` · Sanction ${due.sanctionNo}` : ""} · Due {date(due.dueDate)} · Remaining ₹ {num(due.remaining)}
                </span>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setSelected("")}>
                <X size={16} />
              </button>
            </header>
            <div className="rc-drawer-receipt">
              {options.length ? (
                <label className="field">
                  <span>Receipt to allocate from</span>
                  <select aria-label="Receipt" value={receipt ? chosen : ""} onChange={(e) => setChosen(e.target.value)} disabled={busy}>
                    <option value="">Select a receipt…</option>
                    {options.map((r) => (
                      <option key={r.id} value={r.id}>
                        {`${r.srNo || r.id} · ₹ ${num(leftOf(r))} left · ${date(r.date)}${r.utrNo ? ` · UTR ${r.utrNo}` : ""}`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="rc-err">
                  No approved receipt with an amount left is linked to this due (customer {due.customer}
                  {due.sanctionNo ? `, sanction ${due.sanctionNo}` : ""}, disbursement {due.deal}). Receipts are approved under Collections.
                </p>
              )}
            </div>
            <div className="rc-drawer-body">
              {due.flows.map((flow) => (
                <FlowCard key={flow.id} flow={flow} receiptLeft={receiptLeft} noReceipt={!receipt} busy={busy} onAllocate={allocate} />
              ))}
            </div>
          </aside>
        </>
      )}
    </>
  );
}
