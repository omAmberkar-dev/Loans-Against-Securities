import React from "react";

/*
 * A row of tab buttons. With nothing selected yet, the first tab is the active one.
 * An item may carry a third element, { count, label }: the number of records on that tab
 * needing attention, shown as a small badge after the title when it is above zero, and
 * `label` saying what it counts for a screen reader ("2 drawdowns returned to you").
 * `sub`: the smaller row of status tabs inside a stage (StatusTabs below).
 */
export function Tabs({ items, active, onSelect, sub = false }) {
  return (
    <div className={sub ? "tabs sub" : "tabs"}>
      {items.map(([id, title, note]) => (
        <button className={(active || items[0][0]) === id ? "active" : ""} key={id} onClick={() => onSelect(id)}>
          {title}
          {note?.count > 0 && (
            <span className="tab-count" aria-label={note.label || `${note.count} need attention`} title={note.label}>
              {note.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/*
 * A stage's records by their maker–checker status (human, 2026-10-27), each with its count, the
 * same row on every stage (customer onboarding, sanction, drawdown) so the application reads as
 * one: All, Approved, Pending, Reversed and Rejected, in that order, and every page opens on All
 * (human, 2026-11-09). STATUS_TABS[key] is the
 * record statuses a tab lists ("Reversed" takes "Returned" too: the same SAP status 04,
 * named either way; All, every one). Counts come from `count(key)`; `keys` (optional) is the
 * tabs a stage offers, when it has fewer.
 */
export const STATUS_TABS = [
  ["all", "All", null],
  ["approved", "Approved", ["Approved"]],
  ["pending", "Pending", ["Pending"]],
  ["reversed", "Reversed", ["Reversed", "Returned"]],
  ["rejected", "Rejected", ["Rejected"]],
];
/* The tab every page opens on. */
export const DEFAULT_STATUS_TAB = "all";
export const inStatusTab = (key, status) => {
  const statuses = STATUS_TABS.find(([k]) => k === key)?.[2];
  return statuses === null || !!statuses?.includes(status);
};
/* `extra`: a stage's own tabs after the statuses, [key, title] (counted by `count` too). */
export function StatusTabs({ active, onSelect, count, keys, extra = [] }) {
  return (
    <Tabs
      sub
      items={[...STATUS_TABS.filter(([key]) => !keys || keys.includes(key)), ...extra].map(([key, title]) => [
        key,
        <>
          {title}
          <span className="ra-count">{count(key) || 0}</span>
        </>,
      ])}
      active={active}
      onSelect={onSelect}
    />
  );
}
