/*
 * The drawdown form's collateral: the selected sanction's collateral lines, read-only.
 * A drawdown draws on the cover its sanction already holds, so nothing here is typed
 * again: the security, its product type, ISIN and issuer come from the collateral master
 * (Collateral Master Maintenance), and the quantity, per-unit value and LTV from the line
 * the application saved. Each line's max loan is quantity × collateral value × LTV ÷ 100.
 *
 * The Security column shows the security's name alone (human, 2026-11-19: the class code before it, "400119 –", only
 * repeated what the name says), as a link: it opens a row under the line with the details, the SAP security class
 * among them.
 */
import { productTypeText } from "./collateralMaster.js";
import React, { Fragment, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { TableTotals } from "../components/TableTotals.jsx";
import { indian, lineValue, maxLoanAmount } from "../utils/amount.js";
import { isZero } from "../utils/format.js";
/* A figure as read: blank for none or 0 (human, 2026-11-03). */
const figure = (n) => (isZero(n) ? "" : indian(n));
import { collateralMasterRecords, securityName } from "./collateralMaster.js";

const cell = { padding: "7px 8px", verticalAlign: "middle" };

/*
 * One saved line → what the table shows. A line from the loan application form carries
 * the SAP security class and its per-unit value; an older line (pledged equity, the
 * seeded facilities) its own name, ISIN and price.
 */
export function drawdownLine(l, records) {
  const r = l.securityClass
    ? records.get(`${l.entitySet}/${l.securityClass}`)
    : null;
  const unit = l.unitValue ?? l.price ?? null,
    quantity = l.quantity ?? null,
    ltv = l.ltvPercent ?? null;
  const total =
    quantity != null && unit != null
      ? lineValue(quantity, unit)
      : (l.value ?? null);
  return {
    key: l.securityClass || l.securityId || l.isin,
    // The name; the code only when the collateral master has no name for it.
    security: (r && securityName(r)) || l.name || l.securityClass || l.securityId || "",
    code: l.securityClass || l.securityId || "",
    shortName: r?.shortName || "",
    productType: l.productType || l.collateralType || "",
    isin: r?.isin || l.isin || "",
    issuer: r?.issuerName || r?.issuer || "",
    quantity,
    unit,
    total,
    ltv,
    maxLoan: maxLoanAmount(total, ltv),
  };
}

/* A line's details, under it when its security is opened. */
function LineDetails({ l }) {
  const facts = [
    ["Security class", l.code],
    ["Security name", l.security],
    ["Short name", l.shortName],
    ["ISIN", l.isin],
    ["Issuer", l.issuer],
    ["Product type", productTypeText(l.productType)],
    ["Collateral value (₹)", figure(l.unit)],
    ["LTV", isZero(l.ltv) ? "" : `${l.ltv}%`],
  ].filter(([, v]) => v);
  return (
    <dl className="collateral-details">
      {facts.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DrawdownCollateral({ values, sanction }) {
  const p = sanction(values.proposalId);
  const [opened, setOpened] = useState(null);
  const [master, setMaster] = useState({ records: new Map(), error: "" });
  useEffect(() => {
    let open = true;
    collateralMasterRecords().then(
      (records) =>
        open &&
        setMaster({
          records: new Map(records.map((r) => [r.id, r])),
          error: "",
        }),
      (e) => open && setMaster({ records: new Map(), error: e.message }),
    );
    return () => {
      open = false;
    };
  }, []);
  if (!p)
    return (
      <p className="muted" style={{ gridColumn: "1 / -1", margin: 0 }}>
        Select a sanction to see the collateral it holds.
      </p>
    );
  const lines = (p.collateralLines || []).map((l) =>
    drawdownLine(l, master.records),
  );
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      {master.error && (
        <div className="error" role="alert" style={{ marginBottom: 10 }}>
          The collateral master could not be loaded, so ISIN and issuer are not
          shown: {master.error}
        </div>
      )}
      <div
        className="table-wrap"
        style={{ border: "1px solid var(--line)", borderRadius: 6 }}
      >
        <table
          style={{ tableLayout: "fixed", minWidth: 1140 }}
          aria-label="Sanction collateral"
        >
          <thead>
            <tr>
              <th
                style={cell}
                data-tip="The security, from the collateral master"
              >
                Security
              </th>
              <th
                style={{ ...cell, width: 110 }}
                data-tip="SAP product type of the security"
              >
                Product type
              </th>
              <th style={{ ...cell, width: 130 }}>ISIN</th>
              <th style={{ ...cell, width: 170 }}>Issuer</th>
              <th style={{ ...cell, width: 100 }} className="numeric">
                Quantity
              </th>
              <th
                style={{ ...cell, width: 130 }}
                className="numeric"
                data-tip="The value of one unit"
              >
                Collateral value (₹)
              </th>
              <th
                style={{ ...cell, width: 130 }}
                className="numeric"
                data-tip="Quantity × collateral value"
              >
                Total value (₹)
              </th>
              <th style={{ ...cell, width: 70 }} className="numeric">
                LTV %
              </th>
              <th
                style={{ ...cell, width: 130 }}
                className="numeric"
                data-tip="Quantity × collateral value × LTV ÷ 100"
              >
                Max loan (₹)
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.length ? (
              lines.map((l) => (
                <Fragment key={l.key}>
                <tr className={opened === l.key ? "is-open" : undefined}>
                  <td style={cell}>
                    <button
                      type="button"
                      className="collateral-link"
                      aria-expanded={opened === l.key}
                      aria-controls={`collateral-${l.key}`}
                      data-tip="Show this security's details"
                      onClick={() => setOpened(opened === l.key ? null : l.key)}
                    >
                      {l.security}
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  </td>
                  <td style={cell}>{productTypeText(l.productType)}</td>
                  <td style={cell}>{l.isin}</td>
                  <td style={cell}>{l.issuer}</td>
                  <td style={cell} className="numeric">
                    {isZero(l.quantity)
                      ? ""
                      : l.quantity.toLocaleString("en-IN", {
                          maximumFractionDigits: 3,
                        })}
                  </td>
                  <td style={cell} className="numeric">
                    {figure(l.unit)}
                  </td>
                  <td style={cell} className="numeric">
                    {figure(l.total)}
                  </td>
                  <td style={cell} className="numeric">
                    {isZero(l.ltv) ? "" : `${l.ltv}%`}
                  </td>
                  <td style={cell} className="numeric">
                    {figure(l.maxLoan)}
                  </td>
                </tr>
                {opened === l.key && (
                  <tr className="collateral-detail-row" id={`collateral-${l.key}`}>
                    <td colSpan={9}>
                      <LineDetails l={l} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))
            ) : (
              <tr>
                <td style={cell} colSpan={9}>
                  This sanction has no collateral lines; its pledged holdings
                  are its cover.
                </td>
              </tr>
            )}
          </tbody>
          <TableTotals
            rows={lines}
            columns={[
              null,
              null,
              null,
              null,
              null,
              null,
              { key: "total" },
              null,
              { key: "maxLoan" },
            ]}
          />
        </table>
      </div>
    </div>
  );
}
