import React from "react";
/* `tip`: the button's tooltip (components/Tooltip.jsx). */
export function Button({ children, secondary = false, danger = false, tip, ...p }) {
  return (
    <button
      className={
        "button" + (secondary ? " secondary" : "") + (danger ? " danger" : "")
      }
      data-tip={tip}
      {...p}
    >
      {children}
    </button>
  );
}
