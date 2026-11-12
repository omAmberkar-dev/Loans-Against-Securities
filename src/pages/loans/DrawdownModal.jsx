/* The "+ Drawdown" popup for one facility: three tabs, Basic Details, Fees & Charges and
   Repayment Schedule, all kept mounted (only hidden) so switching never clears them; one Create
   sends them all. */
import React, { useEffect, useRef, useState } from "react";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { Field } from "../../components/Field.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { indian } from "../../utils/amount.js";
import { date, localDay } from "../../utils/format.js";
import { CALC_METHODS, FREQUENCIES, INTEREST_CATEGORIES, MONTH_END, REPAYMENT_FREQUENCIES, REPAYMENT_TYPES, REPAYMENT_TYPE_OPTIONS, labelOf } from "./drawdownCodes.js";
import { RepaymentScheduleEditor, scheduleEntries, scheduleProblem, serializeSchedule } from "./RepaymentSchedule.jsx";
import { REPAYMENT } from "../../utils/repaymentSchedule.js";
import { fmtAmount } from "./loanRules.js";
import { formatDrawdownAmount, parseDrawdownAmount } from "./drawdownAmount.js";
import { loadProductTypes } from "./loanService.js";
import { FeeCharges, FeeSummary, feeProblem, initialFees, serializeFees } from "../../forms/FeeCharges.jsx";
import { NO_FACILITY } from "../../tables/facilityNo.jsx";

const has = (list, v) => list.some((o) => o.value === v);
const optionValue = (options, value) => options.find((o) => o.value === value || o.label === value)?.value;
/* The drawdown's product type: SAP's 23A, "Loan Txn: LAS" (ZFS_SD_TRMMASTER ProductType,
   category 550), shown as LAS (23A); only it is offered (human, 2026-10-08). */
const DRAWDOWN_PRODUCT_TYPE = { code: "23A", label: "LAS (23A)" };

export function DrawdownModal({ facility, request, onClose, onCreate }) {
  const { data } = useWorkspace();
  // What the sanction may still draw (LAS's drawing power, net of pending requests).
  const drawable = data.drawingPower?.[facility.applicationId];
  const [busy, setBusy] = useState(false),
    [errors, setErrors] = useState({}),
    [failure, setFailure] = useState(""),
    // SAP's product types: { loading } → { list } or { list: [], error }.
    [types, setTypes] = useState({ loading: true, list: [], error: "" }),
    [form, setForm] = useState(() => ({
      productType: request?.productType || "",
      /* A new drawdown starts today, or on the facility's start if that is later (as the drawdown
         form does), so the Fees & Charges Date defaults to it at once (human, 2026-11-05). */
      startDate: request?.startDate || (facility.startDate && facility.startDate > localDay() ? facility.startDate : localDay()),
      endDate: request?.endDate || "",
      amountText: request ? formatDrawdownAmount(request.amount, request.currency || facility.currency) : "",
      interestCategory: optionValue(INTEREST_CATEGORIES, request?.interestCategory) || INTEREST_CATEGORIES[0].value,
      rate: request?.rate == null ? "" : String(request.rate),
      calcMethod: optionValue(CALC_METHODS, request?.interestCalc) || CALC_METHODS[0].value,
      frequency: optionValue(FREQUENCIES, request?.frequency) || FREQUENCIES[0].value,
      monthEnd: request?.monthEnd === "Yes" || request?.monthEnd === MONTH_END.yes,
      // No default: the maker picks one (a correction keeps its own, when known).
      repaymentType: optionValue(REPAYMENT_TYPES, request?.repaymentType) || "",
      // Installment and EMI only (human, 2026-11-06); no default either.
      repaymentFreq: optionValue(REPAYMENT_FREQUENCIES, request?.repaymentFreq) || "",
    }));
  // A User Defined schedule's rows (a correction keeps its saved ones, from T018).
  const [scheduleRows, setScheduleRows] = useState(() => scheduleEntries(request?.schedule));
  // Fee/Charges rows: posted on the drawdown's TRM deal when the checker's Approve creates it.
  // A new drawdown opens with one blank entry row; a correction keeps its saved fees.
  const [fees, setFees] = useState(() => (request ? request.fees || [] : initialFees()));
  // Both tabs always (human, 2026-10-29: the Fees & Charges tab in drawdown creation, as on the
  // sanction form); a correction shows its saved fees there, read-only (a resubmission keeps them).
  // Repayment Schedule last (human, 2026-11-06), so the first two stay where makers know them.
  const TABS = ["Basic Details", "Fees & Charges", "Principal Repayment Schedule"];
  const [tab, setTab] = useState(TABS[0]);
  // Set at once on submit: a double click lands two submits before `busy` renders.
  const sending = useRef(false);
  function fetchTypes() {
    setTypes({ loading: true, list: [], error: "" });
    loadProductTypes().then(
      (all) => {
        // SAP's list, kept to LAS (23A): its code and SAP's own description stay as they are.
        const list = all.filter((p) => p.value === DRAWDOWN_PRODUCT_TYPE.code);
        setTypes({ loading: false, list, error: list.length ? "" : "SAP's product type list has no LAS (23A)." });
      },
      (e) => setTypes({ loading: false, list: [], error: e.message }),
    );
  }
  useEffect(fetchTypes, []);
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
  const available = facility.available ?? facility.limit - facility.utilised;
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
  const rateValue = Number(form.rate.trim().replace(/%$/, "")) || 0;
  const scheduleTerms = {
    // The drawdown's interest, shown with the principal (human, 2026-11-11).
    interest: {
      rate: rateValue,
      frequency: labelOf(FREQUENCIES, form.frequency),
      calcMethod: labelOf(CALC_METHODS, form.calcMethod),
      category: labelOf(INTEREST_CATEGORIES, form.interestCategory),
    },
    type: repayment,
    frequency: periodic ? labelOf(REPAYMENT_FREQUENCIES, form.repaymentFreq) : "",
    amount: amount.value,
    rate: rateValue,
    startDate: form.startDate,
    endDate: form.endDate,
    entries: scheduleRows,
  };

  function validate() {
    const e = {};
    if (!form.productType) e.productType = types.error ? "Product types could not be loaded from SAP" : "Required";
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
    if (periodic && !has(REPAYMENT_FREQUENCIES, form.repaymentFreq)) e.repaymentFreq = "Required";
    // The schedule, once the amount and the term it depends on are right.
    const schedule = !e.amount && !e.startDate && !e.endDate && scheduleProblem(scheduleTerms);
    if (schedule) e.schedule = schedule;
    if (form.startDate && form.endDate && form.endDate < form.startDate) e.endDate = "Cannot be before the Start Date";
    const within = (v) => (!facility.startDate || v >= facility.startDate) && (!facility.endDate || v <= facility.endDate);
    const range = `Must fall within ${date(facility.startDate)} and ${date(facility.endDate)}`;
    const fee = request ? "" : feeProblem(serializeFees(fees));
    if (fee) e.fees = fee;
    if (form.startDate && !within(form.startDate)) e.startDate = range;
    if (form.endDate && !e.endDate && !within(form.endDate)) e.endDate = range;
    return e;
  }

  async function submit(ev) {
    ev.preventDefault();
    if (sending.current) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      // The tab with the first problem, so it is in view: the details, the fees, the schedule.
      const keys = Object.keys(e);
      setTab(keys.some((k) => k !== "fees" && k !== "schedule") ? TABS[0] : keys.includes("fees") ? TABS[1] : TABS[2]);
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailure("");
    try {
      const productDesc = types.list.find((p) => p.value === form.productType)?.description || "";
      await onCreate(facility, {
        ...form,
        productDesc,
        amount: amount.value,
        rate: Number(form.rate.trim().replace(/%$/, "")),
        monthEnd: form.monthEnd ? MONTH_END.yes : MONTH_END.no,
        // Only what the type uses: a frequency for Installment / EMI, rows for User Defined.
        repaymentFreq: periodic ? form.repaymentFreq : "",
        schedule: repayment === REPAYMENT.userDefined ? serializeSchedule(scheduleRows) : undefined,
        fees: request ? undefined : serializeFees(fees),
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
    <Modal wide="form" art="drawdown" title={request ? "Correct returned drawdown" : "Drawdown Management"} subtitle={request ? `Drawdown Request ID ${request.srNo || request.requestId}` : "Enter the new drawdown details below"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="ld-modal">
        <div className="modal-body">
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
                ["Current Amount", fmtAmount(facility.utilised, facility.currency)],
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
                options={types.list.map((p) => ({ value: p.value, label: DRAWDOWN_PRODUCT_TYPE.label }))}
                value={form.productType}
                onChange={pick("productType")}
                disabled={types.loading || !types.list.length}
                busy={types.loading}
                invalid={!!errors.productType}
                placeholder={types.loading ? "Loading…" : types.error ? "Unavailable" : "Select…"}
              />
              {types.loading ? (
                <small className="ld-busy">
                  <Loader label="Loading product types" /> Loading product types from SAP…
                </small>
              ) : types.error ? (
                <small className="ld-err" role="alert">
                  {types.error}{" "}
                  <button type="button" className="text-button" onClick={fetchTypes}>
                    Retry
                  </button>
                </small>
              ) : (
                err("productType")
              )}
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
              <Combo label="Principal Repayment Type" options={REPAYMENT_TYPE_OPTIONS} value={form.repaymentType} onChange={pick("repaymentType")} invalid={!!errors.repaymentType} placeholder="Select…" />
              {err("repaymentType")}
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
            <Field size="sm" label="Interest Frequency" required>
              <Combo label="Interest Frequency" options={FREQUENCIES} value={form.frequency} onChange={pick("frequency")} />
              {err("frequency")}
            </Field>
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

          {/* The principal repayment (human, 2026-11-06): what SAP will build for Installment /
              EMI, the maker's own rows for User Defined (RepaymentSchedule.jsx). */}
          <div role="tabpanel" aria-label={TABS[2]} hidden={tab !== TABS[2]}>
            <section className="ld-section">
              <h3>Principal Repayment Schedule{repayment ? ` (${repayment})` : ""}</h3>
              <RepaymentScheduleEditor
                {...scheduleTerms}
                onChange={(rows) => {
                  setScheduleRows(rows);
                  clearError("schedule");
                }}
                error={errors.schedule}
              />
            </section>
          </div>

          {/* The same Fees & Charges as the sanction form's tab: one blank row to start, + Row,
              the totals on the total colour; a correction's saved fees, read-only. */}
          <div role="tabpanel" aria-label={TABS[1]} hidden={tab !== TABS[1]}>
            <section className="ld-section">
              <h3>Fees &amp; Charges</h3>
              {request ? (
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
                />
              )}
            </section>
          </div>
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
          <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
            {busy ? (
              <>
                <Loader label={request ? "Resubmitting drawdown" : "Creating drawdown"} /> {request ? "Resubmitting…" : "Creating…"}
              </>
            ) : (
              request ? "Resubmit Drawdown" : "Create Drawdown"
            )}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
