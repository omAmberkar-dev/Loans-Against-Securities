import React from "react";
import { alphaOut } from "../../utils/sapNumber.js";
import { dateText, titleCase } from "../../utils/format.js";

/* A value worth a line: not missing, not blank, not the "—" placeholder. */
const shown = (v) => v !== undefined && v !== null && v !== false && v !== "" && v !== "—";
/* A value shown exactly as it is, not as an SAP number or a date: an ID whose leading zeros are
   part of it (a Demat ID, DP ID or BO ID). Blank stays blank, so the pair is still left out. */
export const verbatim = (v) => (shown(v) ? <>{v}</> : "");

// Names, contact details and narrative values need a whole row inside their card.
// Giving these the same narrow track as an amount split partner names and emails.
const needsRow = (label, value) =>
  /^(?:customer(?: legal)?(?: name)?|borrower(?: name)?|partner|(?:SAP )?business partner(?: \(SAP\))?|company code|account holder(?: name)?)$/i.test(label) ||
  /address|remarks|reference|issuer|long name|description|email/i.test(label) ||
  (typeof value === "string" && value.length > 32);

/*
 * Label/value pairs as a definition grid. Pairs with no value are left out, so a pop-up
 * lists what the record holds rather than a column of dashes. With a `title` the grid is
 * a titled section (a bordered card), so a pop-up reads as a few groups of related
 * fields; a section whose every value is empty is left out whole. A pair's optional third
 * entry is its class ("is-total": a total, on the total colour).
 */
export const details = (entries, title) => {
  const kept = entries.filter(([, v]) => shown(v));
  if (!kept.length) return null;
  const grid = (
    <dl className="details-grid">
      {kept.map(([a, b, className]) => (
        <div key={a} className={[className, needsRow(a, b) && "detail-field-wide"].filter(Boolean).join(" ")}>
          <dt>{a}</dt>
          {/* An SAP number reads without its ALPHA zeros (utils/sapNumber.js). */}
          <dd>{dateText(alphaOut(b))}</dd>
        </div>
      ))}
    </dl>
  );
  return title ? (
    <section className="detail-section">
      <h3>{titleCase(title)}</h3>
      {grid}
    </section>
  ) : (
    grid
  );
};

/* A titled section around anything else: a table, a list, a note. */
export const section = (title, children) => (
  <section className="detail-section">
    <h3>{titleCase(title)}</h3>
    <div className="detail-section-body">{children}</div>
  </section>
);
