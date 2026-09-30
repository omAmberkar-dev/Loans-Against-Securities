import React from "react";
export function Field({ label, children, className = "", ...props }) {
  return (
    <label className={"field" + (className ? " " + className : "")}>
      <span>
        {label}
        {props.required && <em> *</em>}
      </span>
      {children || <input {...props} />}
    </label>
  );
}
