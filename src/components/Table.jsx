import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Search } from "lucide-react";
import { csv } from "../utils/export.js";
import { money } from "../utils/format.js";
import { EmptyState } from "./EmptyState.jsx";
/* The empty state's picture follows what the table lists (the reference UI). */
const illustrationFor = (name) =>
  /customer/i.test(name) ? "customers" : /collateral|pledge|securit/i.test(name) ? "collateral" : "empty";
/*
 * A money column, right-aligned and set in tabular numerals so the digits line up down
 * the column. Detected from the header rather than declared per column: every amount
 * column in this application carries its unit as "(₹)" in the label, which is also what
 * tells a reader the cell is a figure. `numeric: true` marks a column that is a figure
 * without being an amount (a count, a rate); `numeric: false` opts one out.
 */
const numeric = (c) => c.numeric ?? /\(₹\)/.test(c.label);
/*
 * A column with nothing in it is left out (human, 2026-10-13): one whose every row is blank
 * ("", null, or the "—" / "–" placeholders), judged on all the rows, not the filtered ones,
 * so columns do not come and go while filtering. Kept whatever it holds: the link column,
 * a column marked `keep`, one drawn from other fields (a render whose key is on no row:
 * an action button, say), and every column while there are no rows at all.
 */
const blank = (v) => v === undefined || v === null || v === "" || v === "—" || v === "–";
const hasData = (c, rows) =>
  c.keep ||
  !rows.length ||
  (c.render && !rows.some((r) => Object.hasOwn(r, c.key))) ||
  rows.some((r) => !blank(c.export ? c.export(r) : r[c.key]));
/*
 * A row opens from its first cell — the id, reference or name that identifies it — or
 * from the column marked `link: true` when the identifier is not the first column. There
 * is no separate "View" column: the same click, in the place the eye already is.
 */
/* A value kept on one line: a number, or short text, or text with no spaces (a date, a code,
   an id); longer text wraps so the table fits its card (components.css). */
const whole = (v) => typeof v === "number" || (typeof v === "string" && (v.length <= 20 || !/\s/.test(v)));

export function Table({
  cols: allCols,
  rows,
  name = "Records",
  onRow,
  filterKey,
  filters = [],
  // What `filters` are, for the dropdown's "All …" option and label.
  filterLabel = "statuses",
  filterColumns = [],
  exportLabel = false,
  // The status the filter starts on (the checker's queue opens on Pending).
  initialFilter = "",
  // A few rows inside a pop-up: no search, export or pager, every row shown.
  plain = false,
}) {
  const [columnFilters, setColumnFilters] = useState({});
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState(initialFilter),
    [sort, setSort] = useState(null),
    [page, setPage] = useState(0);
  useEffect(() => setPage(0), [search, filter, columnFilters, rows.length]);
  let list = rows.filter(
    (r) =>
      (!filter || String(r[filterKey]) === filter) &&
      Object.entries(columnFilters).every(
        ([key, value]) => !value || String(r[key] ?? "") === value,
      ) &&
      Object.values(r)
        .filter((v) => typeof v !== "object")
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  if (sort)
    list = [...list].sort((a, b) => {
      const x = a[sort.key],
        y = b[sort.key];
      return (
        (typeof x === "number"
          ? x - y
          : String(x ?? "").localeCompare(String(y ?? ""))) * sort.dir
      );
    });
  const size = plain ? Math.max(1, list.length) : 8;
  const pages = Math.max(1, Math.ceil(list.length / size));
  const linkCol = allCols[Math.max(0, allCols.findIndex((c) => c.link))];
  const cols = allCols.filter((c) => c === linkCol || hasData(c, rows));
  const current = Math.min(page, pages - 1);
  return (
    <div className={"data-table" + (plain ? " plain" : "")}>
      {!plain && (
        <div className="table-tools">
          <div className="search">
            <Search size={15} aria-hidden="true" />
            <input
              className="input"
              aria-label={"Search " + name}
              data-tip="Searches every column"
              placeholder={"Search " + name.toLowerCase() + "…"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {filters.length > 0 && (
            <select
              aria-label={filterLabel === "statuses" ? "Filter status" : "Filter " + filterLabel}
              className={filter ? "is-set" : undefined}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All {filterLabel}</option>
              {filters.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          )}
          {filterColumns.map((key) => (
            <select
              key={key}
              aria-label={
                "Filter " + (cols.find((c) => c.key === key)?.label || key)
              }
              className={columnFilters[key] ? "is-set" : undefined}
              value={columnFilters[key] || ""}
              onChange={(e) =>
                setColumnFilters({ ...columnFilters, [key]: e.target.value })
              }
            >
              <option value="">
                All {cols.find((c) => c.key === key)?.label || key}
              </option>
              {[...new Set(rows.map((r) => String(r[key] ?? "")))]
                .filter(Boolean)
                .sort()
                .map((value) => (
                  <option key={value}>{value}</option>
                ))}
            </select>
          ))}
          {(search || filter || Object.values(columnFilters).some(Boolean)) && (
            <button
              className="text-button"
              onClick={() => {
                setSearch("");
                setFilter("");
                setColumnFilters({});
              }}
            >
              Clear filters
            </button>
          )}
          <span className="table-count">{list.length} records</span>
          <button
            className={exportLabel ? "button secondary small" : "icon-button"}
            data-tip="Download the records shown, with the filters applied, as a CSV file"
            aria-label={"Export " + name}
            onClick={() => csv(name, cols, list)}
          >
            <Download size={16} />
            {exportLabel && "Export"}
          </button>
        </div>
      )}
      <div className="table-wrap" tabIndex={0} role="region" aria-label={name + " table"}>
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th
                  key={c.key}
                  className={numeric(c) ? "numeric" : undefined}
                  aria-sort={sort?.key === c.key ? (sort.dir > 0 ? "ascending" : "descending") : undefined}
                >
                  <button
                    className={numeric(c) ? "numeric" : undefined}
                    data-tip={`Sort by ${c.label.toLowerCase()}; click again to reverse`}
                    onClick={() =>
                      setSort({
                        key: c.key,
                        dir: sort?.key === c.key ? -sort.dir : 1,
                      })
                    }
                  >
                    {c.label}
                    {sort?.key !== c.key ? (
                      <ArrowUpDown size={12} aria-hidden="true" />
                    ) : sort.dir > 0 ? (
                      <ArrowUp size={12} aria-hidden="true" className="sorted" />
                    ) : (
                      <ArrowDown size={12} aria-hidden="true" className="sorted" />
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.slice(current * size, current * size + size).map((r, i) => (
              <tr key={r.id || i} style={{ "--row": i }}>
                {cols.map((c) => {
                  const value = c.render ? c.render(r) : r[c.key];
                  return (
                    <td
                      key={c.key}
                      className={
                        [numeric(c) && "numeric", c.wrap && "wrap", !c.wrap && whole(value) && "nowrap"]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    >
                      {c === linkCol && onRow ? (
                        <button
                          className="table-link"
                          aria-label={"Open " + (r.name || r.id || "record")}
                          data-tip="Open details"
                          onClick={() => onRow(r)}
                        >
                          {value}
                        </button>
                      ) : (
                        value
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {cols.some((c) => c.total) && (
            <tfoot>
              <tr>
                {cols.map((c, index) => (
                  <td
                    key={c.key}
                    className={numeric(c) ? "numeric" : undefined}
                  >
                    {index === 0
                      ? "Filtered total"
                      : c.total
                        ? money(
                            list.reduce(
                              (sum, r) => sum + Number(r[c.key] || 0),
                              0,
                            ),
                          )
                        : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
        {!list.length && (
          <EmptyState compact={plain} illustration={illustrationFor(name)} title={`No ${name.toLowerCase()} found.`}>
            New records will appear here when you complete the relevant workflow.
          </EmptyState>
        )}
      </div>
      {!plain && (
        <footer className="table-footer">
          <span>
            Showing {list.length ? current * size + 1 : 0}–
            {Math.min((current + 1) * size, list.length)} of {list.length}
          </span>
          <div>
            <button className="button secondary small" disabled={current === 0} onClick={() => setPage(current - 1)}>
              Previous
            </button>
            <span>
              {current + 1} / {pages}
            </span>
            <button
              className="button secondary small"
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
            >
              Next
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
