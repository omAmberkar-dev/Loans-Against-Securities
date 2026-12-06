import React, { useEffect, useRef, useState } from "react";
import { DetailsGateNotice } from "../forms/DetailsGateNotice.jsx";
import { Button } from "./Button.jsx";
import { Combo } from "./Combo.jsx";
import { Field, ReadonlyField } from "./Field.jsx";
import { FormSection } from "./FormSection.jsx";
import { Modal } from "./Modal.jsx";
import { indian, parseAmount, parsePercent } from "../utils/amount.js";
import { fieldOfError, flagFieldSoon } from "../utils/fieldFocus.js";
import { fieldSize } from "../utils/fieldSize.js";
import { useDetailsGate } from "../forms/detailsGate.js";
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
 *    check() message does). Both are red (styles/uniform.css).
 *  - checkOnLeave: the check() and warn() messages wait until the field is first left (or
 *    a save is tried), so a value being typed is not called wrong half-way (an ISIN).
 *  - options / load(): a pick list. Every one is a Combo (Combo.jsx): it opens
 *    downwards with a search box. Required unless `required: false`. `options` may be
 *    a function of the form's values, for a list that narrows on an earlier pick; a
 *    value no longer in it must be picked again.
 *  - then(value, values): run when a pick list is picked; the fields it returns are set
 *    with it (clearing the picks below it, filling defaults from what was picked).
 *  - span: 2 — the field takes two columns of a three-column form (a long name, say).
 *  - tab: the name of the tab the field sits on. If any field names one, the form shows
 *    tabs: the fields without one on BASIC_TAB (open first), the others on theirs, in the
 *    order they first appear. Every tab stays mounted (only hidden), so switching never
 *    clears what was entered; one submit sends every tab.
 *  - tip: the field's tooltip. Computed, amount and percent fields have a default.
 *  - maxLength: the most characters a text input accepts (an SAP field's length).
 *  - default on a load() list (a company code, say): picked when the form opens, and
 *    cleared when the API's list does not hold it, so it is never sent unoffered.
 *  - follow(values): an amount field filled from a figure the form works out (the
 *    Sanction Amount from the max loan) and kept in step with it until the user types
 *    their own; clearing the field follows the figure again. A value the form opened
 *    with (an edit) is the user's own.
 *  - row: consecutive fields with the same `row` share one line across the form, each
 *    at its own size (utils/fieldSize.js).
 *  - size: xs … full, how wide the field is; worked out from its kind when not given.
 *  - total: a computed figure that totals other fields, shown on the total colour.
 *  - component: the field draws itself across the grid (a list of lines, say), given
 *    { value, onChange, error, values, ...props } (values: the whole form's, normalised);
 *    serialize(value) turns what it holds into what is submitted. Its check() message
 *    shows once a save has been tried.
 * `columns={3}` lays the fields out three to a row (two on a tablet, one on a phone),
 * each heading opening its own section; without it the form keeps its two columns.
 */
const PARSE = { amount: parseAmount, percent: parsePercent };
/* Each field's tooltip: its own `tip`, else what its kind needs explaining. */
const TIP = {
  amount: "Type an amount such as 20,00,000, 20L, 2.5Cr or 1 crore.",
  percent: "Type a percentage such as 50 or 50%.",
};
/* The field's tooltip; its hint joins it there rather than taking a line under the field
   (human, 2026-10-28). */
const tipOf = (f) =>
  [f.tip || (f.compute ? "Filled in automatically. It cannot be edited." : TIP[f.type]), f.hint]
    .filter(Boolean)
    .join(" ") || undefined;
const isInput = (f) => f.type !== "heading" && !f.compute;
/* The list in display order: a field on its own, or the fields that share one `row`. */
const chunks = (list) =>
  list.reduce((out, f) => {
    const last = out[out.length - 1];
    if (f.row && Array.isArray(last) && last[0].row === f.row) last.push(f);
    else out.push(f.row ? [f] : f);
    return out;
  }, []);
/* A value the form opens with, as its field shows it (human, 2026-11-03): an amount or a
   percentage given as a number reads as its figure ("10,00,000", "2%"); none and 0 open
   empty ("wherever the value is 0 just keep it blank"). What the user types is kept as typed. */
const openingText = (f, v) =>
  PARSE[f.type] && typeof v === "number" && Number.isFinite(v) ? (v === 0 ? "" : f.type === "amount" ? indian(v) : v + "%") : v;
/* What a followed figure reads as in its field. */
const followText = (f, n) => (n == null || n === 0 ? "" : f.type === "amount" ? indian(n) : String(n));
export const BASIC_TAB = "Basic Details";
const tabOf = (f) => f.tab || BASIC_TAB;
/* A pick list's options: a fixed list, or one worked out from the form's values. */
const optionsOf = (f, values) => (typeof f.options === "function" ? f.options(values) : f.options);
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
  // A pick list is a Combo, not a native select, so the browser's "required" does not cover it.
  for (const f of fields.filter((f) => (f.options || f.load) && f.required !== false))
    if (values[f.name] === "" || values[f.name] == null) errors[f.name] = "Select one.";
  // A pick an earlier one has ruled out (the list narrowed after it was made).
  for (const f of fields.filter((f) => typeof f.options === "function" && !errors[f.name]))
    if (values[f.name] !== "" && !f.options(values).some((o) => String(o.value ?? o) === String(values[f.name])))
      errors[f.name] = "Select one.";
  // A plain input left empty (the form takes no browser validation: it says which field, in it).
  for (const f of fields.filter((f) => isInput(f) && !f.component && !f.options && !f.load && !PARSE[f.type] && f.type !== "checkbox" && f.required !== false))
    if (String(values[f.name] ?? "").trim() === "") errors[f.name] = f.requiredMessage || "Required.";
  for (const f of fields.filter((f) => f.type === "number" && !errors[f.name] && values[f.name] !== "" && values[f.name] != null)) {
    const n = Number(values[f.name]);
    if (!Number.isFinite(n)) errors[f.name] = "Enter a number.";
    else if (f.min !== undefined && n < f.min) errors[f.name] = f.minMessage || `Must be at least ${f.min}.`;
    else if (f.max !== undefined && n > f.max) errors[f.name] = `Must be at most ${f.max}.`;
  }
  for (const f of fields.filter((f) => f.type === "email" && !errors[f.name] && values[f.name]))
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values[f.name])) errors[f.name] = "Enter a valid email address, such as name@company.com.";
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
 * A pick list, always a Combo with a search box. With `display(value)`, the open list
 * keeps each option's full label ("C0001 · Anil Gupta") while the closed field shows
 * only display(value) ("C0001").
 */
function Picker({ f, value, onChange, remote, values }) {
  const options = remote ? remote.options : optionsOf(f, values);
  return (
    <Combo
      label={f.label}
      options={options.map((o) => ({ value: o.value ?? o, label: o.label ?? o }))}
      value={value}
      onChange={onChange}
      display={f.display}
      disabled={remote ? !options.length : undefined}
      busy={remote?.loading}
      placeholder={remote?.loading ? "Loading…" : remote?.error ? "Unavailable" : "Select…"}
    />
  );
}
export function Form({
  fields,
  initial = {},
  onSubmit,
  onClose,
  submit = "Save",
  columns,
  // What a save waits on, shown beside the buttons with the seconds so far ("Waiting for SAP").
  waiting,
  /* { title, message, ok }: asked once the form is valid, before anything is sent (the
     Sanction Maker's Save and Initiate Pledging, human, 2026-11-03). Cancel sends nothing. */
  confirm,
  /* The customer's details a save waits on (forms/detailsGate.js): while missing, the save stays disabled. */
  gate,
}) {
  const [values, setValues] = useState(() =>
      Object.fromEntries(
        fields
          .filter(isInput)
          .map((f) => [
            f.name,
            openingText(f, initial[f.name] ?? f.default) ??
              (f.type === "checkbox" ? false : ""),
          ]),
      ),
    ),
    // Fields the user has left once: their parse errors show from then on.
    [left, setLeft] = useState({}),
    // follow() fields holding the user's own figure (or one the form opened with).
    [typed, setTyped] = useState(() =>
      Object.fromEntries(
        fields.filter((f) => f.follow && String(initial[f.name] ?? "") !== "").map((f) => [f.name, true]),
      ),
    ),
    [tried, setTried] = useState(false),
    /* The fields changed since the last Submit: their errors stay hidden until the next one
       (human, 2026-11-03: an error goes as soon as the field is entered again, and comes back
       only when Submit is clicked). */
    [quiet, setQuiet] = useState({}),
    [error, setError] = useState(""),
    /* The field the banner above the buttons is about ("" for a server message naming none). */
    [errorField, setErrorField] = useState(""),
    [busy, setBusy] = useState(false),
    [asking, setAsking] = useState(false),
    /* Set synchronously on submit: `busy` disables the button only after a render,
       and a double click lands two submits before that — two SAP facilities. */
    saving = useRef(false),
    formRef = useRef(null),
    // A server message about one field: { name, message }, shown under it until it is changed.
    [problem, setProblem] = useState(null),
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
        .then((r) => {
          if (!open) return;
          setRemote((all) => ({ ...all, [f.name]: r }));
          // A default the API does not offer is not kept (9990 where SAP has no 9990).
          if (f.default != null && !r.options.some((o) => String(o.value ?? o) === String(f.default)))
            setValues((v) => (String(v[f.name]) === String(f.default) ? { ...v, [f.name]: "" } : v));
        });
    return () => {
      open = false;
    };
  }, [fields]);
  /* A field `pinned` (the sanction form's review notes) is kept out of the body and shown as one line above the buttons,
     so it stays at the bottom while the form scrolls. */
  const pinnedField = fields.find((f) => f.pinned) || null;
  const visible = pinnedField ? fields.filter((f) => f !== pinnedField) : fields;
  // Tabs, if any field names one: [name, fields] in order, Basic Details first.
  const groups = visible.some((f) => f.tab)
    ? [...new Set([BASIC_TAB, ...visible.map(tabOf)])].map((name) => [name, visible.filter((f) => tabOf(f) === name)])
    : null;
  const [tab, setTab] = useState(BASIC_TAB);
  useEffect(() => setProblem(null), [values]);
  /* What the user typed or picked into a field (never a component's own update, such as the
     collateral lines filling a price): its error is hidden until the next Submit. */
  /* The banner goes with it (human, 2026-11-09: "as soon as I do the entry in the mandatory field
     the error pop up must go"): editing the field it names clears it, and any edit clears a
     message that names no field. The next Submit checks everything again. */
  const edited = (name) => {
    setQuiet((q) => (q[name] ? q : { ...q, [name]: true }));
    if (error && (!errorField || errorField === name)) {
      setError("");
      setErrorField("");
    }
  };
  /* Seconds the save has waited. SAP can take minutes (a new security class: up to 2 min,
     then about 1 min of checking whether it saved it anyway), so the wait is told, not hidden. */
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (!busy) return setWaited(0);
    const started = Date.now(),
      tick = setInterval(() => setWaited(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [busy]);
  // Takes the user to a field: its tab, then the field itself, scrolled to and flashed.
  const goTo = (name) => {
    const f = fields.find((x) => x.name === name);
    if (groups && f) setTab(tabOf(f));
    flagFieldSoon(name, formRef.current);
  };
  const shownError = (f) => (problem?.name === f.name ? problem.message : tried && !quiet[f.name] ? errors[f.name] || "" : "");
  const { out, errors } = normalise(fields, values);
  const details = useDetailsGate(gate, out);
  /* Each follow() field with the figure it should read. A field keeps following while the user has
     not typed into it, and also while it still reads the figure it last followed (an amount left at
     the max, or opened at it): the user pinned it only by choosing a different figure. */
  const lastFollow = useRef(null);
  const following = fields
    .filter((f) => f.follow)
    .map((f) => [f.name, followText(f, f.follow(out))]);
  const followKey = JSON.stringify([following, fields.filter((f) => f.follow).map((f) => [!!typed[f.name], typed[f.name] ? null : values[f.name]])]);
  useEffect(() => {
    const prev = lastFollow.current;
    lastFollow.current = Object.fromEntries(following);
    // Untyped fields follow always; a typed one is replaced whenever the figure itself changes
    // (a quantity added or dropped), so the sanction moves with the collateral both ways.
    const next = Object.fromEntries(
      following.filter(([name, text]) => {
        if (values[name] === text) return false;
        return !typed[name] || (prev != null && prev[name] !== text);
      }),
    );
    if (Object.keys(next).length) {
      setValues((v) => ({ ...v, ...next }));
      setTyped((t) => ({ ...t, ...Object.fromEntries(Object.keys(next).map((n) => [n, false])) }));
    }
  }, [followKey]);
  for (const [name, r] of Object.entries(remote))
    if (r.loading) errors[name] = "Still loading. Wait a moment.";
    else if (r.error) errors[name] = r.error;
  /* The banner's field is right now (typed, picked, or a component's lines corrected): the banner
     goes at once. A server message stays until its field (or, naming none, any field) changes. */
  const bannerSettled = !!error && !!errorField && !errors[errorField] && problem?.name !== errorField;
  useEffect(() => {
    if (bannerSettled) {
      setError("");
      setErrorField("");
    }
  }, [bannerSettled]);
  async function save(e) {
    e.preventDefault();
    if (saving.current || details.blocked) return;
    setTried(true);
    setQuiet({});
    setProblem(null);
    const bad = fields.find((f) => errors[f.name]);
    if (bad) {
      // The problem's own tab, then the field itself, so its message is in view.
      goTo(bad.name);
      setErrorField(bad.name);
      return setError(`${bad.label}: ${errors[bad.name]}`);
    }
    if (confirm) return setAsking(true);
    return send();
  }
  async function send() {
    if (saving.current) return;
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
      // The field the server's message is about (named by the server, or by its label).
      const name = fieldOfError(e, fields);
      setErrorField(name || "");
      if (name) {
        setProblem({ name, message: e.message });
        goTo(name);
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  /* One field as the grid lays it out (or as a cell of a `row`). */
  const renderField = (f) =>
    f.component ? (
      <div key={f.name} data-field={f.name} style={{ gridColumn: "1 / -1" }}>
        <f.component
          {...f.props}
          value={values[f.name]}
          values={out}
          onChange={(v) => setValues({ ...values, [f.name]: v })}
          error={shownError(f) || undefined}
        />
      </div>
    ) : f.type === "heading" ? (
      // A titled group of the fields after it (the reference UI's form section).
      <FormSection key={f.name} title={f.label} />
    ) : f.compute ? (
      <ReadonlyField
        key={f.name}
        field={f.name}
        label={f.label}
        tip={tipOf(f)}
        amount={!!f.format}
        size={!f.format && typeof out[f.name] === "string" && out[f.name].length > 28 ? "full" : fieldSize(f)}
        className={f.total ? "is-total" : ""}
        // A worked-out figure of 0 reads blank, as none does (human, 2026-11-03).
        value={
          out[f.name] == null || out[f.name] === 0
            ? ""
            : f.format
              ? f.format(out[f.name])
              : out[f.name]
        }
      />
    ) : (
      <Field
        key={f.name}
        field={f.name}
        label={f.label}
        size={fieldSize(f)}
        className={[f.span === 2 && "span-2", shownError(f) && "has-error"].filter(Boolean).join(" ")}
        required={f.required !== false && f.type !== "checkbox"}
        tip={tipOf(f)}
      >
        {f.options || f.load ? (
          <Picker
            f={f}
            remote={remote[f.name]}
            value={values[f.name]}
            values={values}
            onChange={(v) => {
              edited(f.name);
              setValues({ ...values, [f.name]: v, ...f.then?.(v, values) });
            }}
          />
        ) : f.type === "textarea" ? (
          <textarea
            rows="3"
            placeholder={f.placeholder}
            required={f.required !== false}
            aria-invalid={!!shownError(f) || undefined}
            value={values[f.name]}
            onChange={(e) => {
              edited(f.name);
              setValues({ ...values, [f.name]: e.target.value });
            }}
          />
        ) : PARSE[f.type] ? (
          <input
            type="text"
            inputMode="decimal"
            className="amount"
            placeholder={f.placeholder}
            required={f.required !== false}
            aria-invalid={!!shownError(f) || undefined}
            value={values[f.name]}
            onChange={(e) => {
              edited(f.name);
              setValues({ ...values, [f.name]: e.target.value });
              // A typed figure is the user's; an emptied field follows the form's again.
              if (f.follow) setTyped((t) => ({ ...t, [f.name]: e.target.value.trim() !== "" }));
            }}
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
            onChange={(e) => {
              edited(f.name);
              setValues({
                ...values,
                [f.name]:
                  f.type === "checkbox"
                    ? e.target.checked
                    : e.target.value,
              });
            }}
            onBlur={() => f.checkOnLeave && setLeft({ ...left, [f.name]: true })}
          />
        )}{" "}
        {problem?.name === f.name ? (
          <small role="alert">
            <em>{problem.message}</em>
          </small>
        ) : remote[f.name]?.error ? (
          <small role="alert">
            <em>{remote[f.name].error}</em>
          </small>
        ) : shownError(f) ? (
          <small role="alert">
            <em>{shownError(f)}</em>
          </small>
        ) : (
          f.warn &&
          values[f.name] !== "" &&
          (left[f.name] || !f.checkOnLeave) &&
          f.warn(out) && (
            <small className="warn-text" role="alert">
              {f.warn(out)}
            </small>
          )
        )}
      </Field>
    );
  return (
    <form onSubmit={save} ref={formRef} noValidate>
      <div className="modal-body">
        <DetailsGateNotice details={details} />
        {groups && (
          <div className="tabs" role="tablist" aria-label="Form sections">
            {groups.map(([name]) => (
              <button
                type="button"
                key={name}
                role="tab"
                aria-selected={tab === name}
                className={tab === name ? "active" : ""}
                onClick={() => setTab(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        {/* Each tab is a plain wrapper that carries `hidden`: on the grid itself, .form-grid's
            display: grid would override it and show every tab at once. */}
        {(groups || [[BASIC_TAB, visible]]).map(([name, list]) => {
          const grid = (
        <div key={name} className={"form-grid" + (columns === 3 ? " cols-3" : "")}>
          {chunks(list).map((c) =>
            Array.isArray(c) ? (
              <div
                key={c[0].row}
                className="form-row"
              >
                {c.map(renderField)}
              </div>
            ) : (
              renderField(c)
            ),
          )}
        </div>
          );
          // Without tabs the grid is the form, exactly as before.
          return groups ? (
            <div key={name} role="tabpanel" aria-label={name} hidden={tab !== name}>
              {grid}
            </div>
          ) : (
            grid
          );
        })}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {gate && details.checking && (
          <p className="panel-note" role="status">
            Checking the customer's details…
          </p>
        )}
      </div>
      {pinnedField && (
        <div className="review-notes">
          <textarea
            rows="1"
            maxLength={500}
            aria-label={pinnedField.label}
            placeholder={pinnedField.placeholder || pinnedField.label}
            value={values[pinnedField.name] ?? ""}
            onChange={(e) => setValues({ ...values, [pinnedField.name]: e.target.value })}
          />
        </div>
      )}
      <footer className="modal-foot">
        {busy && waiting && (
          <span className="form-waiting" role="status">
            {waiting}…{waited >= 5 && ` ${waited} s.`} Keep this open: the answer shows here.
          </span>
        )}
        <Button secondary type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button loading={busy} disabled={details.blocked} tip={details.blocked ? "Enter the customer's details first" : undefined}>
          {busy ? "Saving…" : submit}
        </Button>
      </footer>
      {asking && (
        <Modal title={confirm.title} onClose={() => setAsking(false)} band={false}>
          <div className="modal-body">
            <p>{confirm.message}</p>
          </div>
          <footer className="modal-foot">
            <Button secondary type="button" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                setAsking(false);
                send();
              }}
            >
              {confirm.ok}
            </Button>
          </footer>
        </Modal>
      )}
    </form>
  );
}
