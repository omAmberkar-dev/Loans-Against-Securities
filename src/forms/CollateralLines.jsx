/*
 * The loan application's collateral, one line per holding (workbook Loan Application
 * sheet: ISIN · scrip · qty · price, totalled into the collateral value). Choosing a
 * collateral type narrows the security list to that type and fills in that type's
 * policy LTV; price and ISIN come from the securities master, so only the quantity
 * (and the LTV, where it differs from policy) is typed. Each line carries its own
 * value × LTV; the application's max loan is their total. "+" adds a line; ticked
 * lines can be deleted together.
 */
import React, { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { indian, maxLoanAmount, parsePercent } from "../utils/amount.js";

let seq = 0;
export const newLine = () => ({
  key: ++seq,
  collateralType: "",
  securityId: "",
  quantity: "",
  ltvPercent: "",
});
/* A quantity as typed → units, or null when it is not a positive number. */
export const units = (q) =>
  /^\d+(\.\d{1,3})?$/.test(String(q).trim()) && Number(q) > 0
    ? Number(q)
    : null;
/* An LTV as typed ("50", "50%") → the percentage, or null when it cannot be read. */
export const ltv = (v) => parsePercent(v).value ?? null;
const paise = (n) => Math.round(n * 100) / 100;
const cell = { padding: "7px 8px", verticalAlign: "middle" };
const full = { width: "100%" };

export function CollateralLines({
  value: lines,
  onChange,
  types,
  securitiesFor,
  security,
  ltvFor,
  error,
}) {
  const [ticked, setTicked] = useState([]);
  const set = (key, patch) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = () => {
    onChange(lines.filter((l) => !ticked.includes(l.key)));
    setTicked([]);
  };
  const all = lines.length > 0 && ticked.length === lines.length;
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      <div
        className="table-wrap"
        style={{ border: "1px solid var(--line)", borderRadius: 6 }}
      >
        {/* Fixed layout: the security column takes what the others leave, so a long
            security name never pushes the table wider than the form. */}
        <table style={{ tableLayout: "fixed", minWidth: 900 }}>
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }}>
                <input
                  type="checkbox"
                  aria-label="Select all collateral lines"
                  checked={all}
                  onChange={() => setTicked(all ? [] : lines.map((l) => l.key))}
                />
              </th>
              <th style={{ ...cell, width: 150 }}>Collateral type *</th>
              <th style={cell}>Security *</th>
              <th style={{ ...cell, width: 100 }} className="numeric">
                Quantity *
              </th>
              <th style={{ ...cell, width: 100 }} className="numeric">
                Price (₹)
              </th>
              <th style={{ ...cell, width: 120 }} className="numeric">
                Value (₹)
              </th>
              <th style={{ ...cell, width: 80 }} className="numeric">
                LTV % *
              </th>
              <th style={{ ...cell, width: 120 }} className="numeric">
                Max loan (₹)
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const sec = security(l.securityId),
                qty = units(l.quantity),
                value = sec && qty ? paise(qty * sec.price) : null,
                max = maxLoanAmount(value, ltv(l.ltvPercent));
              return (
                <tr key={l.key}>
                  <td style={cell}>
                    <input
                      type="checkbox"
                      aria-label={`Select collateral line ${i + 1}`}
                      checked={ticked.includes(l.key)}
                      onChange={() =>
                        setTicked(
                          ticked.includes(l.key)
                            ? ticked.filter((k) => k !== l.key)
                            : [...ticked, l.key],
                        )
                      }
                    />
                  </td>
                  <td style={cell}>
                    <select
                      style={full}
                      aria-label={`Collateral type, line ${i + 1}`}
                      value={l.collateralType}
                      onChange={(e) =>
                        /* A new type empties the security (the old one is not of it)
                           and brings that type's policy LTV, which can be changed. */
                        set(l.key, {
                          collateralType: e.target.value,
                          securityId: "",
                          ltvPercent: String(ltvFor(e.target.value) ?? ""),
                        })
                      }
                    >
                      <option value="">Select…</option>
                      {types.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  <td style={cell}>
                    <select
                      style={full}
                      aria-label={`Security, line ${i + 1}`}
                      value={l.securityId}
                      disabled={!l.collateralType}
                      onChange={(e) =>
                        set(l.key, { securityId: e.target.value })
                      }
                    >
                      <option value="">
                        {l.collateralType ? "Select…" : "Choose a type first"}
                      </option>
                      {securitiesFor(l.collateralType).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {s.isin}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={cell}>
                    <input
                      style={full}
                      aria-label={`Quantity, line ${i + 1}`}
                      className="amount"
                      inputMode="decimal"
                      placeholder="0"
                      value={l.quantity}
                      onChange={(e) => set(l.key, { quantity: e.target.value })}
                    />
                  </td>
                  <td style={cell} className="numeric">
                    {sec ? indian(sec.price) : "—"}
                  </td>
                  <td style={cell} className="numeric">
                    {value != null ? indian(value) : "—"}
                  </td>
                  <td style={cell}>
                    <input
                      style={full}
                      aria-label={`LTV %, line ${i + 1}`}
                      className="amount"
                      inputMode="decimal"
                      placeholder="%"
                      value={l.ltvPercent}
                      onChange={(e) =>
                        set(l.key, { ltvPercent: e.target.value })
                      }
                    />
                  </td>
                  <td style={cell} className="numeric">
                    {max != null ? indian(max) : "—"}
                  </td>
                </tr>
              );
            })}
            {!lines.length && (
              <tr>
                <td colSpan="8" style={{ ...cell, color: "var(--muted)" }}>
                  No collateral added. Use “Add collateral” to add a holding.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <Button
          type="button"
          secondary
          onClick={() => onChange([...lines, newLine()])}
        >
          <Plus size={15} />
          Add collateral
        </Button>
        <Button
          type="button"
          secondary
          disabled={!ticked.length}
          onClick={remove}
        >
          <Trash2 size={15} />
          Delete selected
        </Button>
      </div>
      {error && (
        <small role="alert" style={{ display: "block", marginTop: 8 }}>
          <em style={{ fontStyle: "normal", color: "#c77374" }}>{error}</em>
        </small>
      )}
    </div>
  );
}
