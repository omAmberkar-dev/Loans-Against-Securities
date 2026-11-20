/*
 * KPI card (the reference UI): a headline figure with its label, caption and icon.
 * `tone` (blue, green, amber, red, navy) colours the label's dot, the icon tile and the
 * accent rail along the card's foot; the figure and its words stay black / white. A card
 * can be `featured` (a blue card with white type) for the one figure a page leads with.
 */
import React from "react";
import { figure } from "../utils/format.js";
/* The tones LAS pages used before the reference palette, as its nearest tone. */
const TONE = { teal: "green", purple: "navy" };
export function KpiCard({ title, value, caption, icon: Icon, tone = "blue", featured = false, onClick }) {
  const t = TONE[tone] || tone;
  // A card with `onClick` opens its page: a button for the keyboard too (Enter and Space).
  const press = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };
  return (
    <div
      className={"stat tone-" + t + (featured ? " featured" : "") + (onClick ? " clickable" : "")}
      onClick={onClick}
      onKeyDown={onClick ? press : undefined}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div>
        <span>
          <i className="stat-dot" aria-hidden="true" />
          {title}
        </span>
        <i className={"tone-icon " + t}>
          <Icon size={18} aria-hidden="true" />
        </i>
      </div>
      {/* A zero figure reads blank (utils/format.js figure). */}
      <strong>{figure(value)}</strong>
      <small>{caption}</small>
    </div>
  );
}
/* The call form the pages already use. */
export const stat = (title, value, caption, Icon, tone = "blue", featured = false) => (
  <KpiCard title={title} value={value} caption={caption} icon={Icon} tone={tone} featured={featured} />
);
