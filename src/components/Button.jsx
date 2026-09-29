import React from "react";
export function Button({ children, secondary = false, danger = false, ...p }) {
  return (
    <button
      className={
        "button" + (secondary ? " secondary" : "") + (danger ? " danger" : "")
      }
      {...p}
    >
      {children}
    </button>
  );
}
