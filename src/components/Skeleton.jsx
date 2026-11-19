/*
 * Skeleton loaders (human, 2026-11-17): while a card's SAP data is read, the card shows the shape
 * of what is coming, shimmering, instead of a spinner and a sentence. One component, four shapes:
 *
 *   table  a header bar and `rows` rows of `cols` cells (a list, report or register)
 *   lines  `rows` text lines, the last shorter (a note, a document list, a detail)
 *   form   `rows` label-and-field pairs in two columns (a selection or entry card)
 *   chart  a title bar over a block (a chart or graph card)
 *
 * `label` is what is loading, announced to assistive technology (role="status", aria-busy) and
 * the only text unless `caption` adds a visible, muted line under the shape (what the wait is
 * for, when that helps: "Valuing at today's prices"). The bars are decorative (aria-hidden).
 * Colours come from the theme tokens, so light and dark need nothing extra. Motion (skeleton.css; human,
 * 2026-11-19): one soft wave across every bar, a delayed fade-in, rows following one another; all of it
 * stops under prefers-reduced-motion.
 */
import React from "react";
import "../styles/skeleton.css";

const bar = (key, style) => <i key={key} className="sk-bar" style={style} />;
/* Cell widths vary a little from row to row, so the grid reads as data and not as a pattern. */
const WIDTHS = [78, 56, 88, 64, 72, 48, 82, 60];
const widthOf = (r, c) => `${WIDTHS[(r * 3 + c) % WIDTHS.length]}%`;

export function Skeleton({ variant = "table", rows, cols, label = "Loading", caption, className = "" }) {
  const n = rows ?? (variant === "lines" ? 3 : variant === "form" ? 4 : 5);
  let body;
  if (variant === "lines") {
    body = Array.from({ length: n }, (_, r) => bar(r, { width: r === n - 1 && n > 1 ? "55%" : `${[92, 84, 96][r % 3]}%` }));
  } else if (variant === "form") {
    body = (
      <div className="sk-form">
        {Array.from({ length: n * 2 }, (_, k) => (
          <div key={k} className="sk-field">
            <i className="sk-bar sk-label" style={{ width: `${[38, 52, 44][k % 3]}%` }} />
            <i className="sk-bar sk-input" />
          </div>
        ))}
      </div>
    );
  } else if (variant === "chart") {
    body = (
      <>
        <i className="sk-bar sk-title" />
        <i className="sk-bar sk-block" />
      </>
    );
  } else {
    const c = cols ?? 6;
    const grid = { gridTemplateColumns: `repeat(${c}, minmax(0, 1fr))` };
    body = (
      <div className="sk-table">
        <div className="sk-row sk-head" style={grid}>
          {Array.from({ length: c }, (_, k) => bar(k, { width: `${[46, 58, 40, 52][k % 4]}%` }))}
        </div>
        {Array.from({ length: n }, (_, r) => (
          <div key={r} className="sk-row" style={{ ...grid, "--i": r }}>
            {Array.from({ length: c }, (_, k) => bar(k, { width: widthOf(r, k) }))}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={["skeleton", `sk-${variant}`, className].filter(Boolean).join(" ")} role="status" aria-busy="true" aria-label={label}>
      <div aria-hidden="true">{body}</div>
      {caption && <small className="sk-caption">{caption}</small>}
    </div>
  );
}
