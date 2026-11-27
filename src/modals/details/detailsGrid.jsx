import React from "react";
import { Banknote, ClipboardCheck, FileText, Landmark, MapPin, Phone, ShieldCheck, User, Wallet } from "lucide-react";
import { alphaOut } from "../../utils/sapNumber.js";
import { dateText, titleCase } from "../../utils/format.js";

/* A value worth a line: not missing, not blank, not the "—" placeholder. */
const shown = (v) => v !== undefined && v !== null && v !== false && v !== "" && v !== "—";
/* A value shown exactly as it is, not as an SAP number or a date: an ID whose leading zeros are
   part of it (a Demat ID, DP ID or BO ID). Blank stays blank, so the pair is still left out. */
export const verbatim = (v) => (shown(v) ? <>{v}</> : "");

// Only prose needs a whole row (an address, remarks, a description, a long value); a name, an ID or an
// email wraps inside its own column, so every group keeps the same column grid (human, 2026-11-19).
const needsRow = (label, value) =>
  /address|remarks|description|long name/i.test(label) || (typeof value === "string" && value.length > 60);

/*
 * Label/value pairs as a definition grid. Pairs with no value are left out, so a pop-up
 * lists what the record holds rather than a column of dashes. With a `title` the grid is
 * a titled section (a bordered card), so a pop-up reads as a few groups of related
 * fields; a section whose every value is empty is left out whole. A pair's optional third
 * entry is its class ("is-total": a total, on the total colour).
 */
export const NOT_PROVIDED = "Not Provided";
/* `keepEmpty` (the customer onboarding pop-ups, 2026-11-26): a pair with no value keeps its label and reads
   "Not provided", so the section always lists the same fields. */
export const details = (entries, title, { keepEmpty = false, gridClass = "" } = {}) => {
  const kept = keepEmpty ? entries : entries.filter(([, v]) => shown(v));
  if (!kept.length) return null;
  const grid = (
    <dl className={["details-grid", gridClass].filter(Boolean).join(" ")}>
      {kept.map(([a, b, className]) => (
        <div key={a} className={[className, needsRow(a, b) && "detail-field-wide"].filter(Boolean).join(" ")}>
          <dt>{a}</dt>
          {/* An SAP number reads without its ALPHA zeros (utils/sapNumber.js). */}
          <dd className={shown(b) ? undefined : "not-provided"}>{shown(b) ? dateText(alphaOut(b)) : NOT_PROVIDED}</dd>
        </div>
      ))}
    </dl>
  );
  return title ? (
    <section className="detail-section">
      <h3>{heading(title)}</h3>
      {grid}
    </section>
  ) : (
    grid
  );
};

/*
 * The summary strip at the top of a record pop-up (human, 2026-11-19): the few fields that say
 * what this record is, on one line above its sections. An entry whose third value is "lead" is
 * the headline figure, set large (a receipt's amount, a sanction's limit). Empty values are
 * left out like in `details`.
 */
export const strip = (entries) => {
  const kept = entries.filter(([, v]) => shown(v));
  if (!kept.length) return null;
  return (
    <dl className="detail-strip">
      {kept.map(([a, b, className]) => (
        <div key={a} className={className}>
          <dt>{a}</dt>
          <dd>{dateText(alphaOut(b))}</dd>
        </div>
      ))}
    </dl>
  );
};

/* A group title with its icon chip (drawn only when <html data-detail-header="chip"> is set, src/main.jsx;
   without it the chip is hidden and the title stands alone). The icon follows the title's wording. */
const ICONS = [
  [/contact|phone|email/i, Phone],
  [/bank/i, Landmark],
  [/payment|receipt|amount|fee|charge|invoice|allocat|appropriation/i, Wallet],
  [/address/i, MapPin],
  [/collateral|security|securities|pledg/i, ShieldCheck],
  [/customer|identity|partner|borrower|party/i, User],
  [/workflow|approval|decision|record|status/i, ClipboardCheck],
  [/terms|loan|interest|sanction|facility|drawdown|application/i, Banknote],
];
export const heading = (title) => {
  const Icon = (typeof title === "string" && ICONS.find(([re]) => re.test(title))?.[1]) || FileText;
  return (
    <>
      <span className="detail-icon" aria-hidden="true">
        <Icon size={14} />
      </span>
      {typeof title === "string" ? titleCase(title) : title}
    </>
  );
};

/* A titled section around anything else: a table, a list, a note. */
export const section = (title, children) => (
  <section className="detail-section">
    <h3>{heading(title)}</h3>
    <div className="detail-section-body">{children}</div>
  </section>
);
