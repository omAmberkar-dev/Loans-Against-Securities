import React from "react";
import { totalText } from "../tables/layout.js";

// Native workflow grids retain their selection/editing rules and share amount totals.
// Null entries reserve non-amount cells so totals stay under their matching headings.
export function TableTotals({
  columns,
  rows,
  label = "Total",
  unit = "actual",
}) {
  const labelAt = columns.findIndex((c) => !c);
  return (
    <tfoot>
      <tr>
        {columns.map((c, i) => (
          <td key={c?.key || i} className={c ? "numeric r num" : undefined}>
            {c ? totalText(c, rows, unit) : i === labelAt ? label : ""}
          </td>
        ))}
      </tr>
    </tfoot>
  );
}
