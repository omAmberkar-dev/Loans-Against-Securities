/* The "+ Drawdown" popup: Basic Details (built) and Fee/Charges (shell only, fields to follow). */
import React, { useState } from "react";
import { Button } from "../../components/Button.jsx";
import { Field } from "../../components/Field.jsx";
import { Modal } from "../../components/Modal.jsx";
import { parseAmount } from "../../utils/amount.js";
import { date } from "../../utils/format.js";
import { CALC_METHODS, CURRENCIES, FREQUENCIES, INTEREST_CATEGORIES, PRODUCT_TYPES, REPAYMENT_METHODS } from "./loanMock.js";
import { fmtAmount } from "./loanRules.js";

export function DrawdownModal({ facility, onClose, onCreate }) {
  const [inner, setInner] = useState("basic"),
    [busy, setBusy] = useState(false),
    [errors, setErrors] = useState({}),
    [form, setForm] = useState({
      productType: "",
      startDate: "",
      endDate: "",
      amountText: "",
      currency: facility.currency,
      interestCategory: INTEREST_CATEGORIES[0],
      monthEnd: false,
      rate: "",
      calcMethod: CALC_METHODS.at(-1).value,
      frequency: FREQUENCIES[0],
      repayment: REPAYMENT_METHODS[0].value,
    });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const available = facility.limit - facility.utilised;
  const amount = parseAmount(form.amountText);
  /* Amount above Available is a warning, not an error: facilities can be over-utilised. */
  const overAvailable = amount.value > available;

  function validate() {
    const e = {};
    if (!form.productType) e.productType = "Required";
    if (!form.startDate) e.startDate = "Required";
    if (!form.endDate) e.endDate = "Required";
    if (amount.error) e.amount = amount.error;
    else if (amount.value == null) e.amount = "Required";
    else if (!(amount.value > 0)) e.amount = "Must be greater than 0";
    if (form.rate === "" || Number.isNaN(Number(form.rate)) || Number(form.rate) < 0) e.rate = "Required";
    if (form.startDate && form.endDate && form.endDate <= form.startDate) e.endDate = "End Date must be after Start Date";
    const within = (v) => (!facility.startDate || v >= facility.startDate) && (!facility.endDate || v <= facility.endDate);
    const range = `Must fall within ${date(facility.startDate)} and ${date(facility.endDate)}`;
    if (form.startDate && !within(form.startDate)) e.startDate = range;
    if (form.endDate && !e.endDate && !within(form.endDate)) e.endDate = range;
    return e;
  }

  async function submit(ev) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return setInner("basic");
    setBusy(true);
    await onCreate(facility, { ...form, amount: amount.value, rate: Number(form.rate) });
  }

  const err = (k) => errors[k] && <small className="ld-err">{errors[k]}</small>;
  const pick = (k, options) => (
    <select value={form[k]} onChange={set(k)}>
      {options.map((o) => (
        <option key={o.value ?? o} value={o.value ?? o}>
          {o.label ?? o}
        </option>
      ))}
    </select>
  );

  return (
    <Modal wide title="Drawdown Management" subtitle="Enter the new drawdown details below" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="tabs">
            {[["basic", "Basic Details"], ["fees", "Fee/Charges"]].map(([id, title]) => (
              <button type="button" key={id} className={inner === id ? "active" : ""} onClick={() => setInner(id)}>
                {title}
              </button>
            ))}
          </div>
          {inner === "fees" ? (
            <p className="ld-shell">Fee/Charges fields will be added here.</p>
          ) : (
            <>
              <div className="ld-facility">
                <div className="ld-facility-top">
                  <div>
                    <small>Selected Facility</small>
                    <b>{facility.txnNo}</b>
                    <span>
                      BP {facility.bp} - {facility.bpName}
                    </span>
                  </div>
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

              <h3 className="section-label">Transaction Details</h3>
              <div className="ld-grid">
                <Field label="Co. Code" value={facility.coCode} readOnly />
                <Field label="Business Partner" value={`${facility.bp} - ${facility.bpName}`} readOnly />
                <Field label="Product Type" required>
                  <select value={form.productType} onChange={set("productType")}>
                    <option value="">Select…</option>
                    {PRODUCT_TYPES.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label} - {p.description}
                      </option>
                    ))}
                  </select>
                  {err("productType")}
                </Field>
              </div>

              <h3 className="section-label">Amount and Term</h3>
              <div className="ld-grid">
                <Field label="Start Date" required>
                  <input type="date" value={form.startDate} onChange={set("startDate")} />
                  {err("startDate")}
                </Field>
                <Field label="End Date" required>
                  <input type="date" value={form.endDate} onChange={set("endDate")} />
                  {err("endDate")}
                </Field>
                <Field label="Drawdown Amount" required>
                  <input inputMode="decimal" placeholder="e.g. 20,00,000 or 10L" value={form.amountText} onChange={set("amountText")} />
                  {err("amount")}
                  {overAvailable && <small className="ld-warn">Amount exceeds the available amount; the facility will be over-utilised.</small>}
                </Field>
                <Field label="Currency">{pick("currency", CURRENCIES)}</Field>
              </div>

              <h3 className="section-label">Interest Details</h3>
              <div className="ld-grid">
                <Field label="Interest Category">{pick("interestCategory", INTEREST_CATEGORIES)}</Field>
                <Field label="Interest Rate (%)" required>
                  <input inputMode="decimal" value={form.rate} onChange={set("rate")} />
                  {err("rate")}
                </Field>
                <Field label="Interest Calculation Method">{pick("calcMethod", CALC_METHODS)}</Field>
                <Field label="Interest Frequency">{pick("frequency", FREQUENCIES)}</Field>
                <label className="ld-check">
                  <input type="checkbox" checked={form.monthEnd} onChange={set("monthEnd")} />
                  Month End
                </label>
              </div>

              <h3 className="section-label">Repayment Structure</h3>
              <div className="ld-grid">
                <Field label="Repayment Method">{pick("repayment", REPAYMENT_METHODS)}</Field>
              </div>
            </>
          )}
        </div>
        <footer className="modal-foot">
          <Button type="button" secondary onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            Create Drawdown
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
