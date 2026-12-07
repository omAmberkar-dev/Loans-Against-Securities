/*
 * A list report under Reports & audit (human, 2026-11-04: the Collateral, Sanction and Drawdown
 * Lists as reports, on the DPD / Ageing Report's layout): one screen, its panels one under
 * another, in the DPD report's look (.dpd, reports.css):
 *
 *   Selection Criteria  Company Code, Customer, a date range on the report's own date, and the
 *                       report's own picks (status, security), all built from the rows already
 *                       read; Apply filters them, Reset returns to the report's defaults. Nothing
 *                       is read again: no SAP call is made by a filter.
 *   Report Summary      "As of" (when the rows were read) and the report's KPI cards, from the
 *                       rows the criteria keep.
 *   Generated Report    the shared Table: search, sort, pages, export, totals on the amount
 *                       columns, and Change Layout's subtotals (e.g. by customer). A row opens its
 *                       read-only detail, when the report gives one; no maker or checker action.
 *
 * Props: `title`, `description`, `name` (the table's), `rows` (null while loading), `error`,
 * `readAt` (a Date), `cols`, `onRow`, `dateLabel` and `dateOf(row)` (ISO), `companyOf(row)`,
 * `customerOf(row)` → { code, name }, `picks` ([{ key, label, of(row), defaults }]: more
 * selects), `kpis(rows)` → [[label, value]], `tableProps` (more Table props). `companyOf={null}`
 * leaves out Company Code for rows that have none; `customerLabel` names the Customer criterion
 * otherwise (e.g. "Issuer").
 */
import React, { useMemo, useState } from "react";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { EmptyState } from "../../components/EmptyState.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { date, localDate } from "../../utils/format.js";
import { Skeleton } from "../../components/Skeleton.jsx";

const listed = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), "en", { numeric: true }));

export function ListReport({
  title,
  description,
  name,
  rows,
  error = "",
  readAt,
  cols,
  onRow,
  dateLabel = "Date",
  dateOf = () => "",
  companyOf: companyOfProp,
  customerOf = () => ({ code: "", name: "" }),
  customerLabel = "Customer",
  picks = [],
  kpis = () => [],
  tableProps = {},
}) {
  // null: the rows have no company code, so the criterion is not offered.
  const hasCompany = companyOfProp !== null,
    companyOf = companyOfProp || (() => "");
  const defaults = useMemo(
    () => ({ companyCode: "", customer: "", from: "", to: "", ...Object.fromEntries(picks.map((p) => [p.key, p.defaults ?? ""])) }),
    [picks],
  );
  const [f, setF] = useState(defaults),
    [applied, setApplied] = useState(defaults),
    [problem, setProblem] = useState("");
  const all = rows || [];
  // The pick lists, from every row read (not only those the criteria keep).
  const companies = listed(all.map(companyOf));
  const customerNames = new Map(all.map((r) => customerOf(r)).filter((c) => c.code).map((c) => [c.code, c.name]));
  const customers = listed([...customerNames.keys()]);
  const kept = all.filter((r) => {
    const day = String(dateOf(r) || "").slice(0, 10);
    return (
      (!applied.companyCode || companyOf(r) === applied.companyCode) &&
      (!applied.customer || customerOf(r).code === applied.customer) &&
      (!applied.from || (day && day >= applied.from)) &&
      (!applied.to || (day && day <= applied.to)) &&
      picks.every((p) => !applied[p.key] || p.of(r) === applied[p.key])
    );
  });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  function apply(e) {
    e.preventDefault();
    if (f.from && f.to && f.from > f.to) return setProblem(`${dateLabel} from must not be after ${dateLabel.toLowerCase()} to.`);
    setProblem("");
    setApplied(f);
  }
  const reset = () => {
    setProblem("");
    setF(defaults);
    setApplied(defaults);
  };
  // What the criteria keep, in a line under the Report Summary's title.
  const scope = [
    applied.companyCode && `Company code ${applied.companyCode}`,
    applied.customer && `${customerLabel} ${applied.customer}${customerNames.get(applied.customer) ? ` – ${customerNames.get(applied.customer)}` : ""}`,
    (applied.from || applied.to) && `${dateLabel} ${applied.from ? date(applied.from) : "…"} to ${applied.to ? date(applied.to) : "…"}`,
    ...picks.filter((p) => applied[p.key]).map((p) => `${p.label} ${applied[p.key]}`),
  ].filter(Boolean);
  const stamp = readAt ? localDate(readAt, true) : "";
  return (
    <div className="dpd list-report">
      <div>
        <Panel title={title} subtitle={description} action={stamp && <span className="list-asof">As of {stamp}</span>}>
          <div className="dpd-body">
            <form className="dpd-criteria" onSubmit={apply} aria-label={`${title} selection`} noValidate>
              {hasCompany && (
                <label className="field" data-size="sm">
                  <span>Company Code</span>
                  <Combo
                    label="Company Code"
                    value={f.companyCode}
                    onChange={(v) => set("companyCode")({ target: { value: v } })}
                    options={[{ value: "", label: "All company codes" }, ...companies.map((c) => ({ value: c, label: c }))]}
                  />
                </label>
              )}
              <label className="field" data-size="md">
                <span>{customerLabel}</span>
                <Combo
                  label={customerLabel}
                  value={f.customer}
                  onChange={(v) => set("customer")({ target: { value: v } })}
                  options={[
                    { value: "", label: `All ${customerLabel === "Customer" ? "customers" : `${customerLabel.toLowerCase()}s`}` },
                    ...customers.map((c) => ({ value: c, label: customerNames.get(c) ? `${c} – ${customerNames.get(c)}` : c })),
                  ]}
                />
              </label>
              <label className="field" data-size="sm">
                <span>{dateLabel} from</span>
                <input type="date" aria-label={`${dateLabel} from`} value={f.from} onChange={set("from")} />
              </label>
              <label className="field" data-size="sm">
                <span>{dateLabel} to</span>
                <input type="date" aria-label={`${dateLabel} to`} value={f.to} onChange={set("to")} />
              </label>
              {picks.map((p) => (
                <label className="field" data-size="sm" key={p.key}>
                  <span>{p.label}</span>
                  <Combo
                    label={p.label}
                    value={f[p.key]}
                    onChange={(v) => set(p.key)({ target: { value: v } })}
                    options={[{ value: "", label: "All" }, ...listed([...all.map(p.of), p.defaults]).map((v) => ({ value: v, label: v }))]}
                  />
                </label>
              ))}
              <div className="dpd-run">
                <Button type="submit" small disabled={!rows}>
                  Apply
                </Button>
                <Button type="button" secondary small onClick={reset}>
                  Reset
                </Button>
              </div>
            </form>
            {problem && (
              <ul className="dpd-problems" role="alert">
                <li>{problem}</li>
              </ul>
            )}
          </div>
        </Panel>
      </div>
      {error ? (
        <div className="dpd-results">
          <Panel title="Generated Report">
            <div className="dpd-body">
              <p className="error" role="alert">
                The report could not be read: {error}
              </p>
            </div>
          </Panel>
        </div>
      ) : !rows ? (
        <div className="dpd-results">
          <Panel title="Generated Report">
            <div className="dpd-body">
              <Skeleton variant="table" rows={5} label={`Loading ${title} from SAP`} />
            </div>
          </Panel>
        </div>
      ) : (
        <>
          <div className="dpd-results">
            <Panel title="Report Summary" subtitle={`${stamp ? `As of ${stamp} · ` : ""}${scope.length ? scope.join(" · ") : "All records"}`}>
              <div className="dpd-body">
                <dl className="dpd-facts">
                  {kpis(kept).map(([label, value]) => (
                    <div key={label}>
                      <dt title={label}>{label}</dt>
                      <dd title={String(value)}>{value === "" || value == null ? "—" : value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </Panel>
          </div>
          <div className="dpd-results">
            <Panel title="Generated Report" subtitle={`${kept.length} of ${all.length} records`}>
              <div className="dpd-body">
                {all.length ? (
                  <Table cols={cols} rows={kept} name={name} onRow={onRow} exportLabel initialPageSize={10} {...tableProps} />
                ) : (
                  <EmptyState compact title="Nothing to report">
                    SAP holds no records for this report yet.
                  </EmptyState>
                )}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
