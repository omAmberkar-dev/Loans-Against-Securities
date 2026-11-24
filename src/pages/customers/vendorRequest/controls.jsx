/*
 * The inputs of the Request customer account form, in LAS's own field styling (.field,
 * .form-grid.cols-3, Combo). Each takes `form` (useVendorForm) and the field's `name`, and
 * shows that field's error underneath. Its example is the input's placeholder and its hint a
 * tooltip, so neither takes a line of its own (human, 2026-10-28).
 */
import React from "react";
import { Combo } from "../../../components/Combo.jsx";
import { Panel } from "../../../components/Panel.jsx";
import {
  DEFAULT_COUNTRY_CODE,
  phoneRuleFor,
} from "../../../../server/services/vendor-request-rules.mjs";
import { countryCodes } from "./countryCodes.js";
import { maskAadhaarInput } from "./formatters.js";

/* `group`: the control is more than one (a code and a number), so it is not wrapped in a
   <label>, which would hand a click on the caption to the first of them. */
/* Each field's width, from what it holds (utils/fieldSize.js): the same scale as every
   other form, so a PAN here is as wide as a PAN anywhere. The size is the input's own room:
   wide enough for its longest realistic value (and its "e.g." example) and for its caption on
   one line. A Verify / show button beside the input adds its own width on top (vendorRequest.css,
   .vr-has-action), so the value is never squeezed by the button. */
const SIZE = {
  // Contact
  vendorEmail: "lg", vendorPhone: "lg",
  // Customer information
  gstin: "md", pan: "sm", aadhaar: "md", vendorLegalName: "xl", registrationNumber: "lg",
  vendorType: "sm", legalEntityType: "md", dateOfBirth: "sm", yearEstablished: "sm", currency: "sm", msmeStatus: "sm", cin: "lg",
  udyamNumber: "lg", assignedRm: "md",
  // Demat
  dematId: "md", dpId: "lg", boId: "lg", depository: "md",
  // Registered address
  registeredAddress1: "xl", registeredPostalCode: "sm", registeredCity: "md", registeredState: "lg",
  registeredCountry: "lg",
  // Bank
  accountHolderName: "lg", bankName: "lg", branchName: "lg", accountNumber: "sm", confirmAccountNumber: "sm", ifsc: "sm",
};
export function Fld({ name, label, required, hint, error, span, group, action, children }) {
  const Tag = group ? "div" : "label";
  return (
    <Tag
      className={"field" + (span === 2 ? " span-2" : "") + (action ? " vr-has-action" : "")}
      data-field={name}
      data-size={SIZE[name] || (span === 2 ? "lg" : "md")}
      data-tip={hint || undefined}
    >
      {/* One line, so every caption in a row sits at the same height (a long one ends in "…"
          and shows whole on hover). */}
      <span title={typeof label === "string" ? label : undefined}>
        {label}
        {required && <em> *</em>}
      </span>
      {children}
      {error && (
        <small role="alert">
          <em>{error}</em>
        </small>
      )}
    </Tag>
  );
}

/* `action`: a button beside the input (Verify); `locked`: filled by the screen, not typed;
   `display`: what a locked field shows instead of its value (a verified detail that is not to
   be revealed: the value is still what the form holds and submits). */
export function TextField({ form, name, label, required, hint, example, span, locked, action, display, className, ...input }) {
  const error = form.errors[name];
  const hidden = locked && display !== undefined;
  return (
    <Fld name={name} label={label} required={required} hint={hint} error={error} span={span} action={Boolean(action)}>
      <div className={action ? "vr-inline" : undefined}>
        <input
          id={name}
          className={hidden ? "vr-masked" : undefined}
          value={hidden ? display : form.values[name]}
          onChange={(e) => form.set(name, e.target.value)}
          onBlur={() => form.blur(name)}
          readOnly={locked}
          aria-readonly={locked || undefined}
          aria-invalid={Boolean(error)}
          aria-required={required}
          placeholder={example ? `e.g. ${example}` : undefined}
          {...input}
        />
        {action}
      </div>
    </Fld>
  );
}

/* Twelve digits grouped as "1234 5678 9012". `action`: a button beside it (Verify). */
export function AadhaarField({ form, name, label, required, hint, action }) {
  const error = form.errors[name];
  return (
    <Fld name={name} label={label} required={required} hint={hint} error={error} action={Boolean(action)}>
      <div className={action ? "vr-inline" : undefined}>
        <input
          id={name}
          className="vr-digits"
          inputMode="numeric"
          autoComplete="off"
          placeholder="XXXX XXXX XXXX"
          maxLength={14}
          value={form.values[name]}
          onChange={(e) => form.set(name, maskAadhaarInput(e.target))}
          onBlur={() => form.blur(name)}
          aria-invalid={Boolean(error)}
          aria-required={required}
        />
        {action}
      </div>
    </Fld>
  );
}

/* A text input that suggests matching values as the user types (Country). Picking
   a suggestion, or leaving the field with text that equals one in other letter case, fills in
   the suggestion's own spelling. Unlike a pick list the typed text is kept as it is, so a value
   missing from `suggestions` can still be entered (the form's rules decide if that is allowed). */
export function AutocompleteField({ form, name, label, suggestions, required, hint, example, locked, ...input }) {
  const error = form.errors[name];
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const value = form.values[name];
  const q = value.trim().toLowerCase();
  const starts = suggestions.filter((s) => s.toLowerCase().startsWith(q));
  const matches = q ? [...starts, ...suggestions.filter((s) => !starts.includes(s) && s.toLowerCase().includes(q))] : suggestions;
  const shown = matches.slice(0, 8);
  const listId = `${name}-suggestions`;

  const choose = (s) => {
    form.set(name, s, { check: true });
    setOpen(false);
  };
  const onKeyDown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      setActive((i) => (e.key === "ArrowDown" ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1)));
    } else if (e.key === "Enter" && open && shown[active]) {
      e.preventDefault(); // would otherwise submit the whole form
      choose(shown[active]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation(); // closes the list, not the dialog
      setOpen(false);
    }
  };
  const onBlur = () => {
    setOpen(false);
    const exact = suggestions.find((s) => s.toLowerCase() === q);
    if (exact && exact !== value) form.set(name, exact, { check: true });
    form.blur(name);
  };

  return (
    <Fld name={name} label={label} required={required} hint={hint} error={error}>
      <div className="vr-suggest">
        <input
          id={name}
          role="combobox"
          aria-expanded={open && shown.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder={example ? `e.g. ${example}` : undefined}
          value={value}
          readOnly={locked}
          onChange={(e) => {
            form.set(name, e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => !locked && setOpen(true)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          aria-invalid={Boolean(error)}
          aria-required={required}
          {...input}
        />
        {open && shown.length > 0 && (
          <ul id={listId} className="vr-suggest-list" role="listbox">
            {shown.map((s, i) => (
              <li
                key={s}
                role="option"
                aria-selected={i === active}
                className={i === active ? "active" : ""}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault(); // keeps the input focused, so blur does not close the list first
                  choose(s);
                }}
              >
                {s}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Fld>
  );
}

/* A pick list (Combo). An optional one has a first row that clears the choice. */
export function SelectField({ form, name, label, options, required, hint, locked, placeholder = "Select…" }) {
  const error = form.errors[name];
  const rows = options.map((o) => ({ value: o, label: o }));
  return (
    <Fld name={name} label={label} required={required} hint={hint} error={error}>
      <Combo
        label={label}
        options={required ? rows : [{ value: "", label: placeholder }, ...rows]}
        value={form.values[name]}
        placeholder={placeholder}
        disabled={locked}
        invalid={Boolean(error)}
        onChange={(v) => {
          form.set(name, v, { check: true });
          form.blur(name);
        }}
      />
    </Fld>
  );
}

/* Country code and number as one field. The number is digits only, capped to the country's
   length; a number pasted with its country prefix is tidied. */
/* `action`: a button beside it (Verify); `locked`: verified, so neither part can be edited. */
export function PhoneField({ form, name, codeName, label, required, hint, example, action, locked }) {
  const error = form.errors[name];
  const code = form.values[codeName] || DEFAULT_COUNTRY_CODE;
  const { max } = phoneRuleFor(code);

  const pickCode = (next) => {
    form.set(codeName, next);
    // What is already typed is held to the new country's length and re-checked.
    const typed = String(form.values[name] ?? "");
    if (typed) form.set(name, typed.slice(0, phoneRuleFor(next).max), { check: true });
  };
  // "+91 98765 43210" or "098765 43210" pasted into an Indian number keeps just the 10 digits.
  const paste = (e) => {
    if (code !== "+91") return;
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "");
    const national =
      pasted.length === 12 && pasted.startsWith("91")
        ? pasted.slice(2)
        : pasted.length === 11 && pasted.startsWith("0")
          ? pasted.slice(1)
          : null;
    if (national === null) return;
    e.preventDefault();
    form.set(name, national, { check: true });
  };

  return (
    <Fld name={name} label={label} required={required} hint={hint} error={error} group action={Boolean(action)}>
      <div className={action ? "vr-inline" : undefined}>
      <div className="vr-phone">
        <div className="vr-phone-code">
          <Combo
            label="Country code"
            options={countryCodes.map((c) => ({ value: c.code, label: `${c.country} (${c.code})` }))}
            value={code}
            display={(v) => v}
            invalid={Boolean(error)}
            disabled={locked}
            onChange={pickCode}
          />
        </div>
        <input
          id={name}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          className="vr-digits"
          aria-label={label}
          placeholder={example ? `e.g. ${example}` : undefined}
          maxLength={max}
          value={form.values[name]}
          onChange={(e) => form.set(name, e.target.value.replace(/\D/g, "").slice(0, max))}
          onBlur={() => form.blur(name)}
          onPaste={paste}
          readOnly={locked}
          aria-readonly={locked || undefined}
          aria-invalid={Boolean(error)}
          aria-required={required}
        />
      </div>
      {action}
      </div>
    </Fld>
  );
}

export function CheckboxField({ form, name, label, description, onClick }) {
  const error = form.errors[name];
  return (
    <div className="vr-check-wrap">
      <label className="vr-check">
        <input
          type="checkbox"
          checked={form.values[name]}
          onChange={(e) => form.set(name, e.target.checked, { check: true })}
          onClick={onClick}
          aria-invalid={Boolean(error)}
        />
        <span>
          <b>{label}</b>
          {description && <small>{description}</small>}
        </span>
      </label>
      {error && (
        <small role="alert" className="vr-check-error">
          <em>{error}</em>
        </small>
      )}
    </div>
  );
}

/* A titled card of fields, three to a row (two on a tablet, one on a phone). */
/* `grid`: an extra class for the section's grid (a row laid out its own way). */
export function Section({ title, subtitle, children, columns = true, grid = "" }) {
  return (
    <Panel title={title} subtitle={subtitle} className="vr-section">
      <div className={(columns ? "vr-body form-grid cols-3" : "vr-body") + (grid ? " " + grid : "")}>{children}</div>
    </Panel>
  );
}
