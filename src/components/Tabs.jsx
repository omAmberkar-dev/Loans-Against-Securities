import React from "react";

/*
 * A row of tab buttons. With nothing selected yet, the first tab is the active one.
 * An item may carry a third element, { count, label }: the number of records on that tab
 * needing attention, shown as a small badge after the title when it is above zero, and
 * `label` saying what it counts for a screen reader ("2 drawdowns returned to you").
 */
export function Tabs({ items, active, onSelect }) {
  return (
    <div className="tabs">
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
