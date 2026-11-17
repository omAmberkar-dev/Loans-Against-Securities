import React from "react";
import { titleCase } from "../utils/format.js";
/*
 * Card: the one surface every page is built from — white (light) or a raised dark
 * surface (dark), a 1px border, a header with its title and its action, then its content.
 * Panel is the same component under the name the screens already use.
 *
 * No line under the title (human, 2026-11-11: "remove the sublines ... which we should not
 * show to the customer"): a `subtitle` the screens still pass is not shown.
 */
export function Card({ title, subtitle, action, children, className = "" }) {
  return (
    <section className={"panel card" + (className ? " " + className : "")}>
      {(title || action) && (
        <header className="panel-head">
          <div>
            <h3>{titleCase(title)}</h3>
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}
export const Panel = Card;

/*
 * Section: one logical group inside a card or dialog — a heading over a thin divider,
 * then its fields. Sections are separated by space and a rule, never by another box.
 */
export function Section({ title, action, children, className = "" }) {
  return (
    <div className={"card-section" + (className ? " " + className : "")}>
      {title && (
        <div className="card-section-head">
          <h3 className="section-label">{titleCase(title)}</h3>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/* SectionCard: a card that holds one section of a workflow (a form part, a summary). */
export function SectionCard({ className = "", ...props }) {
  return <Card {...props} className={"section-card" + (className ? " " + className : "")} />;
}
