/* The "+ Drawdown" popup for one facility: two tabs, Basic Details and Fees & Charges, both kept
   mounted (only hidden) so switching never clears them; one Create sends them all. The Principal
   Repayment Schedule tab was removed (human, 2026-11-12); Maturity (User Defined), whose rows
   were typed there, stays in the list but cannot be sent until its structure is added
   (drawdownCodes.js AWAITING_STRUCTURE). */
import { DRAWDOWN_PRODUCT_OPTIONS, productByKey, repaymentAllowed, sanctionDrawdownProduct } from "../../utils/productTypes.js";
import React, { useRef, useState } from "react";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { useDetailsGate } from "../../forms/detailsGate.js";
import { DetailsGateNotice } from "../../forms/DetailsGateNotice.jsx";
import { Field } from "../../components/Field.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { indian } from "../../utils/amount.js";
import { date, localDay, tenureEndDate } from "../../utils/format.js";
import { CALC_METHODS, FREQUENCIES, INTEREST_CATEGORIES, INTEREST_FREQUENCY, MONTH_END, REPAYMENT_FREQUENCIES, REPAYMENT_TYPES, REPAYMENT_TYPE_OPTIONS, AWAITING_STRUCTURE, labelOf } from "./drawdownCodes.js";
import { REPAYMENT } from "../../utils/repaymentSchedule.js";
import { fmtAmount } from "./loanRules.js";
import { formatDrawdownAmount, parseDrawdownAmount } from "./drawdownAmount.js";
import { FeeCharges, FeeSummary, feeProblem, initialFees, newFee, serializeFees } from "../../forms/FeeCharges.jsx";
import { NO_FACILITY } from "../../tables/facilityNo.jsx";

const has = (list, v) => list.some((o) => o.value === v);
const optionValue = (options, value) => options.find((o) => o.value === value || o.label === value)?.value;
/* Said as soon as Maturity is picked, and again on Create: it cannot be sent yet. */
const MATURITY_PENDING = "Maturity's repayment structure is not available yet: choose Bullet, EMI or Repayment for now.";
/* The repayment types a Product Type allows (config/product-types.json): Term Loan Bullet or
   EMI, a credit line Bullet only; all of them until a Product Type is picked. */
const repaymentOptionsOf = (product) => REPAYMENT_TYPE_OPTIONS.filter((o) => repaymentAllowed(product, o.value));

export function DrawdownModal({ facility, request, onClose, onCreate }) {
  const { data } = useWorkspace();
  // `request`: a returned drawdown being corrected, or a pending one the maker edits (2026-11-17).
  const pendingEdit = String(request?.status || "") === "Pending";
  // A pending drawdown being edited is among the pending requests: its own amount is drawable again.
  const ownPending = pendingEdit ? Number(request.amount) || 0 : 0;
  // What the sanction may still draw (LAS's drawing power, net of pending requests).
  const power = data.drawingPower?.[facility.applicationId];
  const drawable = power == null ? power : power + ownPending;
  /* The Product Type the sanction's other drawdowns carry (human, 2026-11-13): a further drawdown
     inherits it, filled in and not changeable (the server refuses any other); null for its first.
     A correction does not count for itself. Read once, as the form opens. */
  const [inherited] = useState(() => sanctionDrawdownProduct(data.requests, facility.applicationId, [request?.id, request?.requestId]));
  /* A new drawdown is not requested while the customer's Bank account details are missing (forms/detailsGate.js);
     the facility's business partner is the customer. A correction or an edit is not gated here. */
  const details = useDetailsGate(request ? null : { kind: "bank", partnerOf: () => facility.bp }, {});
  const [busy, setBusy] = useState(false),
    [errors, setErrors] = useState({}),
    [failure, setFailure] = useState(""),
    [form, setForm] = useState(() => ({
      /* The Product Type, picked here (human, 2026-11-12: on the drawdown, not the sanction):
         Term Loan, Credit Line – Regular or Credit Line – Tranche Based. SAP is sent 23A whatever
         is picked (loanService.js). A correction keeps its own. */
      drawdownProduct: inherited?.key || productByKey(request?.drawdownProduct)?.key || "",
      /* A new drawdown starts today, or on the facility's start if that is later (as the drawdown
         form does), so the Fees & Charges Date defaults to it at once (human, 2026-11-05). */
      startDate: request?.startDate || (facility.startDate && facility.startDate > localDay() ? facility.startDate : localDay()),
      /* A new drawdown ends at the 36th month's end from its start (human, 2026-11-18), or at the
         facility's end when that is sooner; the maker may change it. A correction keeps its own. */
      endDate:
        request?.endDate ||
        tenureEndDate(facility.startDate && facility.startDate > localDay() ? facility.startDate : localDay(), { cap: facility.endDate }),
      amountText: request ? formatDrawdownAmount(request.amount, request.currency || facility.currency) : "",
      interestCategory: optionValue(INTEREST_CATEGORIES, request?.interestCategory) || INTEREST_CATEGORIES[0].value,
      rate: request?.rate == null ? "" : String(request.rate),
      calcMethod: optionValue(CALC_METHODS, request?.interestCalc) || CALC_METHODS[0].value,
      // Always Monthly (drawdownCodes.js INTEREST_FREQUENCY), a correction too.
      frequency: INTEREST_FREQUENCY,
      // Checked for a new drawdown (human, 2026-11-18); a correction keeps its own.
      monthEnd: request ? request.monthEnd === "Yes" || request.monthEnd === MONTH_END.yes : true,
      // No default: the maker picks one (a correction keeps its own when its Product Type allows it).
      // An inherited Product Type that allows only one (a credit line: Bullet) starts with it, as picking it would.
      repaymentType:
        [optionValue(REPAYMENT_TYPES, request?.repaymentType)].find((v) => v && repaymentAllowed(inherited || productByKey(request?.drawdownProduct), v)) ||
        (inherited && repaymentOptionsOf(inherited).length === 1 ? repaymentOptionsOf(inherited)[0].value : ""),
      // Installment and EMI only (human, 2026-11-06); no default either.
      repaymentFreq: optionValue(REPAYMENT_FREQUENCIES, request?.repaymentFreq) || "",
    }));
  // Fee/Charge rows: posted on the drawdown's TRM deal when the checker's Approve creates it. A new drawdown opens with one blank
  // entry row. A drawdown still with the checker, or returned to the maker, keeps its Fee/Charge editable (human, 2026-11-25): the
  // saved row is changed in SAP by the edit or the resubmission, and its date stays within the drawdown's start and end dates.
  const editableFees = !request || pendingEdit || request.status === "Reversed";
  const savedFee = (f) => ({ ...newFee(), flowType: f.flowType, amount: indian(f.amount), date: f.date });
  const [fees, setFees] = useState(() => (request && !editableFees ? request.fees || [] : request?.fees?.length ? request.fees.map(savedFee) : initialFees()));
  // Both tabs always (human, 2026-10-29: the Fees & Charges tab in drawdown creation, as on the
  // sanction form); a correction shows its saved fees there, read-only (a resubmission keeps them).
  // Repayment Schedule last (human, 2026-11-06), so the first two stay where makers know them.
  const TABS = ["Basic Details", "Fees & Charges"];
  const [tab, setTab] = useState(TABS[0]);
  // Set at once on submit: a double click lands two submits before `busy` renders.
  const sending = useRef(false);
  const product = productByKey(form.drawdownProduct);
  const repaymentOptions = repaymentOptionsOf(product);
  /* Picking the Product Type narrows the repayment types: one it no longer allows is cleared,
     and when it allows only one, that one is picked. */
  const pickProduct = (key) => {
    const options = repaymentOptionsOf(productByKey(key));
    setForm((f) => ({
      ...f,
      drawdownProduct: key,
      repaymentType: options.some((o) => o.value === f.repaymentType) ? f.repaymentType : options.length === 1 ? options[0].value : "",
    }));
    setErrors((e) => ({ ...e, drawdownProduct: undefined, repaymentType: undefined }));
    setFailure("");
  };
  // From the latest state, so two quick changes never undo each other.
  /* A field's message goes as soon as it is entered again (human, 2026-11-09: "instant error
     reaction"), and SAP's refusal with it; the next Create checks everything again. */
  const ERROR_OF = { amountText: "amount" };
  const clearError = (k) => {
    const key = ERROR_OF[k] || k;
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
    setFailure("");
  };
  const set = (k) => (e) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    clearError(k);
  };
  const pick = (k) => (v) => {
    setForm((f) => ({ ...f, [k]: v }));
    clearError(k);
  };
  // The same figure the server checks against (LoanDrawdownsMaker.jsx rows).
  const available = (facility.available ?? facility.limit - facility.utilised) + ownPending;
  const amount = parseDrawdownAmount(form.amountText);
  // Whether the amount has been left or entered once: its error shows from then on.
  const [amountLeft, setAmountLeft] = useState(false);
  /* On leaving the field or pressing Enter in it: a readable amount is rewritten as its
     figure ("2.5Cr" → "2,50,00,000" for INR); anything else is left as typed. */
  function convertAmount() {
    setAmountLeft(true);
    const r = parseDrawdownAmount(form.amountText);
    if (!r.error && r.value != null) setForm((f) => ({ ...f, amountText: formatDrawdownAmount(r.value, facility.currency) }));
  }
  /* Amount above Available is a warning, not an error: facilities can be over-utilised. */
  const overAvailable = amount.value > available;
  // The repayment type's name ("EMI"), and whether it repays on a frequency.
  const repayment = labelOf(REPAYMENT_TYPES, form.repaymentType);
  const periodic = repayment === REPAYMENT.installment || repayment === REPAYMENT.emi;

  function validate() {
    const e = {};
    if (!product) e.drawdownProduct = "Required";
    if (!form.startDate) e.startDate = "Required";
    if (!form.endDate) e.endDate = "Required";
    if (amount.error) e.amount = amount.error;
    else if (amount.value == null) e.amount = "Required";
    else if (!(amount.value > 0)) e.amount = "Must be greater than 0";
    else if (drawable != null && amount.value > drawable) e.amount = `Cannot exceed the ${indian(drawable)} this sanction may still draw`;
    const rate = form.rate.trim().replace(/%$/, "");
    if (rate === "") e.rate = "Required";
    else if (!/^\d+(\.\d+)?$/.test(rate)) e.rate = "Enter a number, e.g. 8.50";
    if (!has(INTEREST_CATEGORIES, form.interestCategory)) e.interestCategory = "Required";
    if (!has(FREQUENCIES, form.frequency)) e.frequency = "Required";
    if (!has(CALC_METHODS, form.calcMethod)) e.calcMethod = "Required";
    if (!has(REPAYMENT_TYPES, form.repaymentType)) e.repaymentType = "Required";
    else if (product && !repaymentAllowed(product, form.repaymentType)) e.repaymentType = `Not offered for a ${product.label}`;
    else if (AWAITING_STRUCTURE.includes(form.repaymentType)) e.repaymentType = MATURITY_PENDING;
    if (periodic && !has(REPAYMENT_FREQUENCIES, form.repaymentFreq)) e.repaymentFreq = "Required";
    if (form.startDate && form.endDate && form.endDate < form.startDate) e.endDate = "Cannot be before the Start Date";
    const within = (v) => (!facility.startDate || v >= facility.startDate) && (!facility.endDate || v <= facility.endDate);
    const range = `Must fall within ${date(facility.startDate)} and ${date(facility.endDate)}`;
    const fee = editableFees ? feeProblem(serializeFees(fees), { from: form.startDate, to: form.endDate }) : "";
    if (fee) e.fees = fee;
    if (form.startDate && !within(form.startDate)) e.startDate = range;
    if (form.endDate && !e.endDate && !within(form.endDate)) e.endDate = range;
    return e;
  }

  async function submit(ev) {
    ev.preventDefault();
    if (sending.current || details.blocked) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      // The tab with the first problem, so it is in view: the details, then the fees.
      const keys = Object.keys(e);
      setTab(keys.some((k) => k !== "fees") ? TABS[0] : TABS[1]);
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailure("");
    try {
      await onCreate(facility, {
        ...form,
        amount: amount.value,
        rate: Number(form.rate.trim().replace(/%$/, "")),
        monthEnd: form.monthEnd ? MONTH_END.yes : MONTH_END.no,
        // Only what the type uses: a frequency for Installment / EMI.
        repaymentFreq: periodic ? form.repaymentFreq : "",
        fees: editableFees ? serializeFees(fees) : undefined,
      }, request);
    } catch (err) {
      // The popup stays open with what was typed; the button comes back.
      setFailure(err.message);
      sending.current = false;
      setBusy(false);
    }
  }

  const err = (k) => errors[k] && <small className="ld-err">{errors[k]}</small>;

  return (
    <Modal wide="form" art="drawdown" title={pendingEdit ? "Edit drawdown" : request ? "Correct returned drawdown" : "Drawdown Management"} subtitle={request ? `Drawdown Request ID ${request.srNo || request.requestId}` : "Enter the new drawdown details below"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="ld-modal">
        <div className="modal-body">
          <DetailsGateNotice details={details} />
          <div className="ld-facility">
            {/* The facility's identity, in the header only (not repeated as read-only fields in
                the form): what the drawdown is created under, from `facility` as before. */}
            <div className="ld-facility-top">
              <dl className="ld-facility-id" aria-label="Selected Facility">
                <div>
                  <dt>Facility No</dt>
                  <dd>{facility.facilityNo || NO_FACILITY}</dd>
                </div>
                <div>
                  <dt>Business Partner</dt>
                  <dd>{facility.bp ? `${facility.bp} - ${facility.bpName || ""}`.replace(/ - $/, "") : "–"}</dd>
                </div>
                <div>
                  <dt>Company Code</dt>
                  <dd>{facility.coCode || "–"}</dd>
                </div>
              </dl>
              <span className="ld-pill blue">{facility.currency} FACILITY</span>
            </div>
            <div className="ld-facts">
              {[
                ["Limit Amount", fmtAmount(facility.limit, facility.currency)],
                // Approved drawdowns outstanding plus pending requests (human, 2026-11-13: renamed from "Current Amount").
                ["Utilised Amount", fmtAmount(facility.utilised, facility.currency)],
                ["Available Amount", fmtAmount(available, facility.currency)],
                ["Start Date", date(facility.startDate)],
                ["End Date", date(facility.endDate)],
              ].map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <b>{v}</b>
                </div>
              ))}
            </div>
          </div>
          {request?.reason && <p className="panel-note">Checker remarks: {request.reason}</p>}

          <div className="tabs" role="tablist" aria-label="Drawdown sections">
            {TABS.map((name) => (
              <button type="button" key={name} role="tab" aria-selected={tab === name} className={tab === name ? "active" : ""} onClick={() => setTab(name)}>
                {name}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={TABS[0]} hidden={tab !== TABS[0]}>
          {/* Two columns (human, 2026-11-03): the transaction and its amount and term on the
              left, the interest on the right, each section two fields to a row. */}
          <div className="ld-cols">
          <div className="ld-col">
          <section className="ld-section">
          {/* One section, two fields a row (human, 2026-11-05: compact, no half-empty row):
              Product Type and the amount, then the term, then the currency. Company Code,
              Business Partner and Facility No are in the header above. */}
          <h3>Transaction, Amount and Term</h3>
          <div className="ld-grid four">
            <Field size="md" label="Product Type" required>
              <Combo
                label="Product Type"
                options={DRAWDOWN_PRODUCT_OPTIONS}
                value={form.drawdownProduct}
                onChange={pickProduct}
                invalid={!!errors.drawdownProduct}
                disabled={!!inherited}
                placeholder="Select…"
              />
              {err("drawdownProduct") || (inherited && <small>Same as this sanction's other drawdowns</small>)}
            </Field>
            <Field size="md" label="Drawdown Amount" required>
              <input
                className="amount"
                inputMode="decimal"
                placeholder="e.g. 2.5Cr, 25L, 10T or 1.5M"
                aria-invalid={!!(amount.error && (amountLeft || errors.amount)) || undefined}
                value={form.amountText}
                onChange={set("amountText")}
                onBlur={convertAmount}
                onKeyDown={(e) => {
                  // Enter converts the amount here; it does not submit the form.
                  if (e.key === "Enter") {
                    e.preventDefault();
                    convertAmount();
                  }
                }}
              />
              {/* What the field holds now wins over an error from the last submit. */}
              {amountLeft && amount.error ? <small className="ld-err">{amount.error}</small> : err("amount")}
              {!errors.amount && overAvailable && <small className="ld-warn">Amount exceeds the facility's available amount.</small>}
            </Field>
            <Field size="sm" label="Start Date" required>
              <input type="date" value={form.startDate} onChange={set("startDate")} />
              {err("startDate")}
            </Field>
            <Field size="sm" label="End Date" required>
              <input type="date" value={form.endDate} onChange={set("endDate")} />
              {err("endDate")}
            </Field>
            <Field size="xs" label="Currency" value={facility.currency} readOnly />
            <Field size="md" label="Principal Repayment Type" required>
              <Combo label="Principal Repayment Type" options={repaymentOptions} value={form.repaymentType} onChange={pick("repaymentType")} invalid={!!errors.repaymentType} placeholder="Select…" />
              {err("repaymentType") ||
                (AWAITING_STRUCTURE.includes(form.repaymentType) && <small className="ld-err">{MATURITY_PENDING}</small>)}
            </Field>
            {periodic && (
              <Field size="sm" label="Principal Repayment Frequency" required>
                <Combo label="Principal Repayment Frequency" options={REPAYMENT_FREQUENCIES} value={form.repaymentFreq} onChange={pick("repaymentFreq")} invalid={!!errors.repaymentFreq} placeholder="Select…" />
                {err("repaymentFreq")}
              </Field>
            )}
          </div>
          </section>
          </div>

          <div className="ld-col">
          <section className="ld-section">
          <h3>Interest Details</h3>
          <div className="ld-grid four">
            <Field size="sm" label="Interest Category" required>
              <Combo label="Interest Category" options={INTEREST_CATEGORIES} value={form.interestCategory} onChange={pick("interestCategory")} />
              {err("interestCategory")}
            </Field>
            <Field size="xs" label="Interest Rate (%)" required>
              <input className="amount" inputMode="decimal" placeholder="e.g. 8.50" value={form.rate} onChange={set("rate")} />
              {err("rate")}
            </Field>
            {/* Fixed, not picked (human, 2026-11-12): every drawdown's interest is Monthly. */}
            <Field size="sm" label="Interest Frequency" value={labelOf(FREQUENCIES, INTEREST_FREQUENCY)} readOnly />
            <Field size="md" label="Interest Calculation Method" required>
              <Combo label="Interest Calculation Method" options={CALC_METHODS} value={form.calcMethod} onChange={pick("calcMethod")} />
              {err("calcMethod")}
            </Field>
            <label className="ld-check" data-size="xs">
              <input type="checkbox" checked={form.monthEnd} onChange={(e) => setForm((f) => ({ ...f, monthEnd: e.target.checked }))} />
              Month End
            </label>
          </div>
          </section>
          </div>
          </div>
          </div>

          {/* The same Fees & Charges as the sanction form's tab: one blank row to start, + Row,
              the totals on the total colour; a correction's saved fees, read-only. */}
          <div role="tabpanel" aria-label={TABS[1]} hidden={tab !== TABS[1]}>
            <section className="ld-section">
              <h3>Fees &amp; Charges</h3>
              {!editableFees ? (
                <FeeSummary fees={fees} highlightTotals defaultDate={form.startDate} />
              ) : (
                <FeeCharges
                  value={fees}
                  onChange={(next) => {
                    setFees(next);
                    clearError("fees");
                  }}
                  error={errors.fees}
                  highlightTotals
                  principal={amount.value}
                  defaultDate={form.startDate}
                  rangeOf={() => ({ from: form.startDate || "", to: form.endDate || "" })}
                />
              )}
            </section>
          </div>
          {details.checking && (
            <p className="panel-note" role="status" style={{ marginTop: 14 }}>
              Checking the customer's details…
            </p>
          )}
          {failure && (
            <div className="error" role="alert" style={{ marginTop: 14 }}>
              {failure}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <Button type="button" secondary onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || details.blocked} tip={details.blocked ? "Enter the customer's bank details first" : undefined} aria-busy={busy || undefined}>
            {busy ? (
              <>
                <Loader label={pendingEdit ? "Saving drawdown" : request ? "Resubmitting drawdown" : "Creating drawdown"} />{" "}
                {pendingEdit ? "Saving…" : request ? "Resubmitting…" : "Creating…"}
              </>
            ) : (
              pendingEdit ? "Save changes" : request ? "Resubmit Drawdown" : "Create Drawdown"
            )}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
