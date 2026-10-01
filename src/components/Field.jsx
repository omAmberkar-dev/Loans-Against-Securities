import React from "react";
/* `tip`: what the field is for, shown as a tooltip over the whole field. */
export function Field({ label, children, className = "", tip, ...props }) {
  return (
    <label className={"field" + (className ? " " + className : "")} data-tip={tip}>
      <span>
        {label}
        {props.required && <em> *</em>}
      </span>
      {children || <input {...props} />}
    </label>
  );
}
