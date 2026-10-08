/* A small inline loader in the logo's colours (red, yellow, green, grey); the dots are
   styled by .loader in styles.css. Announced to screen readers by its label. */
import React from "react";

export function Loader({ label = "Loading" }) {
  return (
    <span className="loader" role="status" aria-label={label}>
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
