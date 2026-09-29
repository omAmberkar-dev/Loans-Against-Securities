import React from "react";

/* A row of tab buttons. With nothing selected yet, the first tab is the active one. */
export function Tabs({ items, active, onSelect }) {
  return (
    <div className="tabs">
      {items.map(([id, title]) => (
        <button
          className={(active || items[0][0]) === id ? "active" : ""}
          key={id}
          onClick={() => onSelect(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
