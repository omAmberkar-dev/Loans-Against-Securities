import React from "react";
import { Lock } from "lucide-react";
/* `tip`: what the field is for, shown as a tooltip over the whole field. `field`: its name,
   as data-field, for taking the user to it when it is wrong (utils/fieldFocus.js). */
/* `size`: how wide the value is (utils/fieldSize.js): xs, sm, md, lg, xl or full. */
export function Field({ label, children, className = "", tip, field, size, ...props }) {
  return (
    <label className={"field" + (className ? " " + className : "")} data-tip={tip} data-field={field} data-size={size}>
      <span>
        {label}
        {props.required && <em> *</em>}
      </span>
      {children || <input {...props} />}
    </label>
  );
}
export const FormField = Field;

/*
 * ReadonlyField (the reference UI): a value the system fills in. Grey surface, dashed
 * border and a lock, so it reads as "comes from the system" rather than "type here".
 * `amount`: right-aligned figures. `hint`: a line under the value. The lock and input sit
 * in a <data> rather than a <span>, so the field's only child span stays its label.
 */
export function ReadonlyField({ label, value, tip, amount = false, hint, className = "", field, size }) {
  return (
    <Field label={label} tip={tip} field={field} size={size} className={"is-readonly" + (className ? " " + className : "")}>
      <data className="readonly-control" value={value}>
        <Lock size={13} aria-hidden="true" />
        <input readOnly aria-readonly="true" className={"input" + (amount ? " amount" : "")} value={value} />
      </data>{" "}
      {hint && <small>{hint}</small>}
    </Field>
  );
}
