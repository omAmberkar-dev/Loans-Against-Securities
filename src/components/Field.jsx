import React from "react";
export function Field({ label, children, ...props }) {
  return (
    <label className="field">
      <span>
        {label}
        {props.required && <em> *</em>}
      </span>
      {children || <input {...props} />}
    </label>
  );
}
