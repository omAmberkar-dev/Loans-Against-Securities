/*
 * The loan application's collateral, one line per security (workbook Loan Application
 * sheet). Both pick lists are the collateral master's own (collateralMaster.js): the
 * collateral type is any of SAP's product types, as on Collateral Master Maintenance, and
 * the security is any security that screen lists, narrowed to the type chosen. The LTV is
 * its row's in the LAS collateral table (ZFS_LAS_WEB_T002), and cannot be typed; a
 * security without one is flagged under its line and cannot be saved;
 * the quantity and the collateral value (per unit) are. A line's total value is
 * quantity × collateral value, and its max loan that total × LTV ÷ 100; the
 * application's max loan is their total. "+" adds a line; ticked lines can be deleted
 * together.
 */
import React, { useEffect, useRef, useState } from "react";
import { TableTotals } from "../components/TableTotals.jsx";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Combo } from "../components/Combo.jsx";
import {
  indian,
  lineValue,
  maxLoanAmount,
  parseAmount,
} from "../utils/amount.js";
import {
  collateralMasterRecords,
  missingLtv,
  sanctionCollateralTypeOptions,
  securityLabel,
} from "./collateralMaster.js";

let seq = 0;
export const newLine = () => ({
  key: ++seq,
  productType: "",
  securityId: "",
  quantity: "",
  collateralValue: "",
});
/* A saved line (the application as SAP holds it) as the form holds it, for an edit: its
   security by the collateral master's id, the quantity and per-unit value as typed. */
export const lineFrom = (l) => ({
  key: ++seq,
  productType: l.productType || "",
  securityId: l.entitySet ? `${l.entitySet}/${l.securityClass}` : "",
  quantity: l.quantity == null ? "" : String(l.quantity),
  collateralValue: (l.unitValue ?? l.value) == null ? "" : indian(l.unitValue ?? l.value),
});
/* A quantity as typed → units, or null when it is not a positive number (up to three
   decimals, for mutual fund units). */
export const units = (q) =>
  /^\d+(\.\d{1,3})?$/.test(String(q).trim()) && Number(q) > 0
    ? Number(q)
    : null;
/* What the form shares with its lines: the collateral master records by id (the
   security a line names, and so its LTV) and why they could not be loaded. Filled by
   CollateralLines when it loads; read by the form's totals and checks. */
export const collateralMaster = () => ({ records: new Map(), problem: "" });

const cell = { padding: "7px 8px", verticalAlign: "middle" };
const full = { width: "100%" };
const alert = { fontStyle: "normal" };

/* One pick list's state, as the shared form's load() fields keep theirs. */
const pending = { loading: true, items: [], error: "" };
function useList(load, empty, onLoaded) {
  const [list, setList] = useState(pending);
  useEffect(() => {
    let open = true;
    load().then(
      (items) => {
        onLoaded?.(items, "");
        open && setList({ items, error: items.length ? "" : empty });
      },
      (e) => {
        onLoaded?.([], e.message);
        open && setList({ items: [], error: e.message });
      },
    );
    return () => {
      open = false;
    };
  }, []);
  return list;
}

export function CollateralLines({ value: lines, onChange, master, error }) {
  const [ticked, setTicked] = useState([]),
    // Lines whose value has been left once: a value that cannot be read shows then.
    [left, setLeft] = useState({});
  const types = useList(
    sanctionCollateralTypeOptions,
    "SAP returned neither Equity (23C) nor Mutual Fund (23B).",
  );
  // Every collateral master security; one without an LTV is flagged under its line.
  const records = useList(
    collateralMasterRecords,
    "The collateral master holds no securities yet. Add them in Collateral Master Maintenance first.",
    (items, problem) => {
      master.records = new Map(items.map((r) => [r.id, r]));
      master.problem = problem;
    },
  );
  /* Lines the form opened with (an edit) are valued from the master, which arrives after
     them: once it has, the form is told, so its max loan and totals are worked out at once
     rather than at the user's first change (human, 2026-10-29). */
  const latest = useRef(lines);
  latest.current = lines;
  useEffect(() => {
    if (!records.loading && latest.current.some((l) => l.securityId)) onChange([...latest.current]);
  }, [records.loading]);
  const set = (key, patch) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = () => {
    onChange(lines.filter((l) => !ticked.includes(l.key)));
    setTicked([]);
  };
  const all = lines.length > 0 && ticked.length === lines.length;
  /* Every SAP product type, as Collateral Master Maintenance lists them. */
  const typeOptions = types.items;
  const ofType = (type) => records.items.filter((r) => r.productType === type);
  const placeholder = (list, ready) =>
    list.loading ? "Loading…" : list.error ? "Unavailable" : ready;
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      {[types.error, records.error].filter(Boolean).map((e) => (
        <div
          key={e}
          className="error"
          role="alert"
          style={{ marginBottom: 10 }}
        >
          {e}
        </div>
      ))}
      <div
        className="table-wrap"
        style={{ border: "1px solid var(--line)", borderRadius: 6 }}
      >
        {/* Fixed layout: the security column takes what the others leave, so a long
            security name never pushes the table wider than the form. */}
        <table style={{ tableLayout: "fixed", minWidth: 1140 }}>
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }}>
                <input
                  type="checkbox"
                  aria-label="Select all collateral lines"
                  data-tip="Select every line, to delete them together"
                  checked={all}
                  onChange={() => setTicked(all ? [] : lines.map((l) => l.key))}
                />
              </th>
              <th
                style={{ ...cell, width: 210 }}
                data-tip="SAP product type, the same list Collateral Master Maintenance uses"
              >
                Collateral type *
              </th>
              <th
                style={cell}
                data-tip="A security class from the collateral master, of the type chosen"
              >
                Security *
              </th>
              <th
                style={{ ...cell, width: 110 }}
                className="numeric"
                data-tip="Units held, up to 3 decimals. Saved with the line."
              >
                Quantity *
              </th>
              <th
                style={{ ...cell, width: 150 }}
                className="numeric"
                data-tip="The value of one unit. Type 10,00,000, 10L or 1Cr."
              >
                Collateral value (₹) *
              </th>
              <th
                style={{ ...cell, width: 140 }}
                className="numeric"
                data-tip="Quantity × collateral value"
              >
                Total value (₹)
              </th>
              <th
                style={{ ...cell, width: 90 }}
                className="numeric"
                data-tip="The security's LTV from the collateral master. It cannot be edited."
              >
                LTV %
              </th>
              <th
                style={{ ...cell, width: 130 }}
                className="numeric"
                data-tip="Total value × LTV ÷ 100"
              >
                Max loan (₹)
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const sec = master.records.get(l.securityId),
                parsed = parseAmount(l.collateralValue),
                ltv = sec?.ltvPercent ?? null,
                // Total value = quantity × collateral value; max loan = total × LTV ÷ 100.
                total = lineValue(units(l.quantity), parsed.value ?? null),
                max = maxLoanAmount(total, ltv),
                noLtv = missingLtv(sec);
              return (
                <React.Fragment key={l.key}>
                  <tr>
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
                      <Combo
                        label={`Collateral type, line ${i + 1}`}
                        options={typeOptions}
                        value={l.productType}
                        busy={types.loading}
                        disabled={!typeOptions.length}
                        placeholder={placeholder(types, "Select…")}
                        onChange={(productType) =>
                          /* The security list is the new type's: a security of the
                             old type no longer belongs, and its LTV goes with it. */
                          set(l.key, {
                            productType,
                            securityId:
                              sec?.productType === productType
                                ? l.securityId
                                : "",
                          })
                        }
                      />
                    </td>
                    <td style={cell}>
                      <Combo
                        label={`Security, line ${i + 1}`}
                        options={ofType(l.productType).map((r) => ({
                          value: r.id,
                          label: securityLabel(r),
                        }))}
                        value={l.securityId}
                        busy={records.loading}
                        disabled={
                          !l.productType || !ofType(l.productType).length
                        }
                        placeholder={placeholder(
                          records,
                          !l.productType
                            ? "Choose a type first"
                            : ofType(l.productType).length
                              ? "Select…"
                              : "No securities of this type",
                        )}
                        onChange={(securityId) => set(l.key, { securityId })}
                      />
                    </td>
                    <td style={cell}>
                      <input
                        style={full}
                        aria-label={`Quantity, line ${i + 1}`}
                        className="amount"
                        inputMode="decimal"
                        placeholder="0"
                        aria-invalid={
                          (l.quantity !== "" && units(l.quantity) == null) ||
                          undefined
                        }
                        value={l.quantity}
                        onChange={(e) =>
                          set(l.key, { quantity: e.target.value })
                        }
                      />
                    </td>
                    <td style={cell}>
                      <input
                        style={full}
                        aria-label={`Collateral value, line ${i + 1}`}
                        className="amount"
                        inputMode="decimal"
                        placeholder="e.g. 10L"
                        aria-invalid={!!parsed.error || undefined}
                        value={l.collateralValue}
                        onChange={(e) =>
                          set(l.key, { collateralValue: e.target.value })
                        }
                        /* As the form's own amounts: "10L" becomes "10,00,000". */
                        onBlur={() => {
                          setLeft({ ...left, [l.key]: true });
                          if (parsed.value != null)
                            set(l.key, {
                              collateralValue: indian(parsed.value),
                            });
                        }}
                      />
                      {parsed.error && left[l.key] && (
                        <small role="alert" style={{ display: "block" }}>
                          <em style={alert}>{parsed.error}</em>
                        </small>
                      )}
                    </td>
                    <td
                      style={cell}
                      className="numeric"
                      aria-label={`Total value, line ${i + 1}`}
                    >
                      {total != null ? indian(total) : "—"}
                    </td>
                    <td style={cell}>
                      {/* The security's own LTV: read-only, never typed or assumed. */}
                      <input
                        style={full}
                        aria-label={`LTV %, line ${i + 1}`}
                        className="amount"
                        readOnly
                        aria-readonly="true"
                        tabIndex={-1}
                        data-tip="From the security's collateral master record. It cannot be edited."
                        placeholder="—"
                        value={ltv == null ? "" : ltv + "%"}
                      />
                    </td>
                    <td style={cell} className="numeric">
                      {max != null ? indian(max) : "—"}
                    </td>
                  </tr>
                  {/* A security without an LTV: the reason, under the line. */}
                  {noLtv && (
                    <tr>
                      <td />
                      <td colSpan="7" style={{ ...cell, paddingTop: 0 }}>
                        <small role="alert">
                          <em style={alert}>{noLtv}</em>
                        </small>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {!lines.length && (
              <tr>
                <td colSpan="8" style={{ ...cell, color: "var(--muted)" }}>
                  No collateral added. Use “Add collateral” to add a security.
                </td>
              </tr>
            )}
          </tbody>
          <TableTotals
            highlight
            rows={lines}
            columns={[
              null,
              null,
              null,
              null,
              null,
              {
                key: "total",
                export: (l) =>
                  lineValue(
                    units(l.quantity),
                    parseAmount(l.collateralValue).value ?? null,
                  ),
              },
              null,
              {
                key: "maxLoan",
                export: (l) =>
                  maxLoanAmount(
                    lineValue(
                      units(l.quantity),
                      parseAmount(l.collateralValue).value ?? null,
                    ),
                    master.records.get(l.securityId)?.ltvPercent ?? null,
                  ),
              },
            ]}
          />
        </table>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <Button
          type="button"
          secondary
          tip="Add another security to this application"
          onClick={() => onChange([...lines, newLine()])}
        >
          <Plus size={15} />
          Add collateral
        </Button>
        <Button
          type="button"
          secondary
          disabled={!ticked.length}
          tip="Remove the ticked lines"
          onClick={remove}
        >
          <Trash2 size={15} />
          Delete selected
        </Button>
      </div>
      {error && (
        <small role="alert" style={{ display: "block", marginTop: 8 }}>
          <em style={alert}>{error}</em>
        </small>
      )}
    </div>
  );
}
