/*
 * A headline figure with its caption and icon, as used on the overview.
 */
import React from "react";
export const stat = (title, value, caption, Icon, tone = "blue") => (
  <div className="stat">
    <div>
      <span>{title}</span>
      <i className={tone}>
        <Icon size={20} />
      </i>
    </div>
    <strong>{value}</strong>
    <small>{caption}</small>
  </div>
);
