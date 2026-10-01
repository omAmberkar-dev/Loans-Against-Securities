import React, { useEffect, useRef, useState } from "react";
import { Button } from "./Button.jsx";
import { Combo } from "./Combo.jsx";
import { Field } from "./Field.jsx";
import { indian, parseAmount, parsePercent } from "../utils/amount.js";
/*
 * Opt-in field kinds on top of the plain inputs:
 *  - type "heading": a section title across the grid, not a value.
 *  - type "amount" / "percent": typed as text ("10L", "50%") and submitted as a
 *    number; on leaving the field it is rewritten as the figure ("10,00,000", "50%"),
 *    or the reason it cannot be read shows under it.
 *  - check(values): a cross-field rule; its message shows under the field and blocks
 *    the save.
 *  - compute(values): read-only, recalculated from the other (normalised) values on
 *    every change so it can never go stale. Submitted unless `submit: false`.
 *  - load(): a select whose options come from the API when the form opens. Until
 *    they arrive it reads "Loading…"; a failure, or an empty list (`empty` names
 *    it), shows under the field and blocks the save. There is no fallback list.
 *  - warn(values): a caution shown under the field that does NOT block the save (a
 *    check() message does).
 *  - combo: true — a select drawn as a compact list that always opens downwards, with a
 *    search box when it is long (Combo.jsx). Required unless `required: false`.
 *  - span: 2 — the field takes two columns of a three-column form (a long name, say).
 *  - tip: the field's tooltip. Computed, amount and percent fields have a default.
 *  - maxLength: the most characters a text input accepts (an SAP field's length).
 *  - component: the field draws itself across the grid (a list of lines, say), given
 *    { value, onChange, error, ...props }; serialize(value) turns what it holds into
 *    what is submitted. Its check() message shows once a save has been tried.
 * `columns={3}` lays the fields out three to a row (two on a tablet, one on a phone),
 * each heading opening its own section; without it the form keeps its two columns.
 */
const PARSE = { amount: parseAmount, percent: parsePercent };
/* Each field's tooltip: its own `tip`, else what its kind needs explaining. */
const TIP = {
  amount: "Type an amount such as 20,00,000, 20L, 2.5Cr or 1 crore.",
  percent: "Type a percentage such as 50 or 50%.",
};
const tipOf = (f) =>
  f.tip ||
  (f.compute ? "Filled in automatically. It cannot be edited." : TIP[f.type]);
const isInput = (f) => f.type !== "heading" && !f.compute;
/* Typed values → submitted values, with a message for each field that cannot be read. */
function normalise(fields, values) {
  const out = { ...values },
    errors = {};
  for (const f of fields.filter((f) => PARSE[f.type])) {
    const { value, error } = PARSE[f.type](values[f.name]);
    if (error) errors[f.name] = error;
    else if (value === null) {
      if (f.required !== false) errors[f.name] = "Required.";
    } else if (f.min !== undefined && value < f.min)
      errors[f.name] = f.minMessage || `Must be at least ${f.min}.`;
    out[f.name] = value;
  }
  // A combo is not a native select, so the browser's own "required" does not cover it.
  for (const f of fields.filter((f) => f.combo && f.required !== false))
    if (values[f.name] === "" || values[f.name] == null) errors[f.name] = "Select one.";
  for (const f of fields.filter((f) => f.serialize))
    out[f.name] = f.serialize(values[f.name]);
  for (const f of fields.filter((f) => f.compute)) out[f.name] = f.compute(out);
  // check(values): a message when this field is wrong given the others.
  for (const f of fields.filter((f) => f.check && !errors[f.name])) {
    const message = f.check(out);
    if (message) errors[f.name] = message;
  }
  return { out, errors };
}
/*
 * A select. With `display(value)`, the open list keeps each option's full label
 * ("C0001 · Anil Gupta") while the closed field shows only display(value) ("C0001"):
 * the select's own text is made transparent and the short form is drawn over it, so
 * it stays a native, keyboard-accessible select.
 */
function Picker({ f, value, onChange, remote }) {
  const short = f.display && value !== "" ? f.display(value) : null;
  const options = remote ? remote.options : f.options;
  const ink = f.display ? { color: "var(--ink)" } : undefined;
  if (f.combo)
    return (
      <Combo
        label={f.label}
        options={options.map((o) => ({ value: o.value ?? o, label: o.label ?? o }))}
        value={value}
        onChange={onChange}
        disabled={remote ? !options.length : undefined}
        busy={remote?.loading}
        placeholder={remote?.loading ? "Loading…" : remote?.error ? "Unavailable" : "Select…"}
      />
    );
  const select = (
    <select
      value={value}
      required={f.required !== false}
      disabled={remote ? !options.length : undefined}
      aria-busy={remote?.loading || undefined}
      style={short != null ? { color: "transparent" } : undefined}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="" style={ink}>
        {remote?.loading ? "Loading…" : remote?.error ? "Unavailable" : "Select…"}
      </option>
      {options.map((o) => (
        <option key={o.value ?? o} value={o.value ?? o} style={ink}>
          {o.label ?? o}
        </option>
      ))}
    </select>
  );
  if (short == null) return select;
  return (
    <div style={{ position: "relative" }}>
      {select}
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          left: 11,
          right: 30,
          top: "50%",
          transform: "translateY(-50%)",
          pointerEvents: "none",
          color: "var(--ink)",
          overflow: "hidden",
          whiteSpace: "nowrap",
        }}
      >
        {short}
      </span>
    </div>
  );
}
export function Form({
  fields,
  initial = {},
  onSubmit,
  onClose,
  submit = "Save",
  columns,
}) {
  const [values, setValues] = useState(() =>
      Object.fromEntries(
        fields
          .filter(isInput)
          .map((f) => [
            f.name,
            initial[f.name] ??
              f.default ??
              (f.type === "checkbox" ? false : ""),
          ]),
      ),
    ),
    // Fields the user has left once: their parse errors show from then on.
    [left, setLeft] = useState({}),
    [tried, setTried] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    /* Set synchronously on submit: `busy` disables the button only after a render,
       and a double click lands two submits before that — two SAP facilities. */
    saving = useRef(false),
    // Options of each load() field: { loading } → { options } or { options: [], error }.
    [remote, setRemote] = useState(() =>
      Object.fromEntries(
        fields
          .filter((f) => f.load)
          .map((f) => [f.name, { loading: true, options: [] }]),
      ),
    );
  useEffect(() => {
    let open = true;
    for (const f of fields.filter((f) => f.load))
      Promise.resolve()
        .then(f.load)
        .then(
          (options) => ({
            options,
            error: options.length ? "" : f.empty || "No options were returned.",
          }),
          (e) => ({ options: [], error: e.message }),
        )
        .then((r) => open && setRemote((all) => ({ ...all, [f.name]: r })));
    return () => {
      open = false;
    };
  }, [fields]);
  const { out, errors } = normalise(fields, values);
  for (const [name, r] of Object.entries(remote))
    if (r.loading) errors[name] = "Still loading. Wait a moment.";
    else if (r.error) errors[name] = r.error;
  async function save(e) {
    e.preventDefault();
    if (saving.current) return;
    setTried(true);
    const bad = fields.find((f) => errors[f.name]);
    if (bad) return setError(`${bad.label}: ${errors[bad.name]}`);
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const payload = { ...out };
      for (const f of fields)
        if (f.type === "heading" || (f.compute && f.submit === false))
          delete payload[f.name];
      await onSubmit(payload);
    } catch (e) {
      setError(e.message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save}>
      <div className="modal-body">
        <div className={"form-grid" + (columns === 3 ? " cols-3" : "")}>
          {fields.map((f, i) =>
            f.component ? (
              <f.component
                key={f.name}
                {...f.props}
                value={values[f.name]}
                onChange={(v) => setValues({ ...values, [f.name]: v })}
                error={tried ? errors[f.name] : undefined}
              />
            ) : f.type === "heading" && columns === 3 ? (
              // Sectioned layout: the rule and spacing come from .cols-3 in styles.css.
              <h3 key={f.name} className="section-label form-section">
                {f.label}
              </h3>
            ) : f.type === "heading" ? (
              /* A coloured marker on each section title, and a coloured rule above
                 every section after the first to separate the groups. */
              <h3
                key={f.name}
                className="section-label"
                style={{
                  gridColumn: "1 / -1",
                  margin: 0,
                  ...(i > 0 && {
                    marginTop: 8,
                    paddingTop: 22,
                    backgroundImage:
                      "linear-gradient(90deg, var(--blue), var(--line) 60%, transparent)",
                    backgroundSize: "100% 2px",
                    backgroundRepeat: "no-repeat",
                  }),
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: "inline-block",
                    width: 4,
                    height: 15,
                    borderRadius: 2,
                    background: "var(--blue)",
                    marginRight: 9,
                    verticalAlign: "-2px",
                  }}
                />
                {f.label}
              </h3>
            ) : f.compute ? (
              <Field key={f.name} label={f.label} tip={tipOf(f)}>
                <input
                  readOnly
                  aria-readonly="true"
                  className={f.format ? "amount" : undefined}
                  value={
                    out[f.name] == null
                      ? ""
                      : f.format
                        ? f.format(out[f.name])
                        : out[f.name]
                  }
                />{" "}
                {f.hint && <small>{f.hint}</small>}
              </Field>
            ) : (
              <Field
                key={f.name}
                label={f.label}
                className={f.span === 2 ? "span-2" : ""}
                required={f.required !== false && f.type !== "checkbox"}
                tip={tipOf(f)}
              >
                {f.options || f.load ? (
                  <Picker
                    f={f}
                    remote={remote[f.name]}
                    value={values[f.name]}
                    onChange={(v) => setValues({ ...values, [f.name]: v })}
                  />
                ) : f.type === "textarea" ? (
                  <textarea
                    rows="3"
                    value={values[f.name]}
                    onChange={(e) =>
                      setValues({ ...values, [f.name]: e.target.value })
                    }
                  />
                ) : PARSE[f.type] ? (
                  <input
                    type="text"
                    inputMode="decimal"
                    className="amount"
                    placeholder={f.placeholder}
                    required={f.required !== false}
                    aria-invalid={values[f.name] !== "" && !!errors[f.name]}
                    value={values[f.name]}
                    onChange={(e) =>
                      setValues({ ...values, [f.name]: e.target.value })
                    }
                    /* Leaving the field rewrites what was typed as the figure it
                       means: "10L" becomes "10,00,000", "50" becomes "50%". */
                    onBlur={() => {
                      setLeft({ ...left, [f.name]: true });
                      if (!errors[f.name] && out[f.name] != null)
                        setValues({
                          ...values,
                          [f.name]:
                            f.type === "amount"
                              ? indian(out[f.name])
                              : out[f.name] + "%",
                        });
                    }}
                  />
                ) : (
                  <input
                    type={f.type || "text"}
                    /* Figures are entered right-aligned, the way they are read back. */
                    className={f.type === "number" ? "amount" : undefined}
                    placeholder={f.placeholder}
                    maxLength={f.maxLength}
                    step={f.step || "any"}
                    min={f.min}
                    max={f.max}
                    required={f.required !== false && f.type !== "checkbox"}
                    checked={f.type === "checkbox" ? values[f.name] : undefined}
                    value={f.type !== "checkbox" ? values[f.name] : undefined}
                    onChange={(e) =>
                      setValues({
                        ...values,
                        [f.name]:
                          f.type === "checkbox"
                            ? e.target.checked
                            : e.target.value,
                      })
                    }
                  />
                )}{" "}
                {remote[f.name]?.error ? (
                  <small role="alert">
                    <em>{remote[f.name].error}</em>
                  </small>
                ) : (PARSE[f.type] || f.check) &&
                values[f.name] !== "" &&
                errors[f.name] &&
                (left[f.name] || f.check) ? (
                  <small role="alert">
                    <em>{errors[f.name]}</em>
                  </small>
                ) : f.warn && values[f.name] !== "" && f.warn(out) ? (
                  <small className="warn-text">{f.warn(out)}</small>
                ) : (
                  f.hint && <small>{f.hint}</small>
                )}
              </Field>
            ),
          )}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy}>{busy ? "Saving…" : submit}</Button>
      </footer>
    </form>
  );
}
