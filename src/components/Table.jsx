import { alphaOut } from "../utils/sapNumber.js";
import { SearchSelect } from "./Combo.jsx";
import { dateText } from "../utils/format.js";
import React, { useEffect, useRef, useState } from "react";
import { onServerLayouts, serverStandard } from "../tables/layoutStore.js";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Download,
  Search,
} from "lucide-react";
import { csv } from "../utils/export.js";
import { treeGroups } from "../tables/tree.js";
/* A cell as it is read: SAP's numbers without their ALPHA zeros, ISO dates as DD-MM-YYYY. */
const shownValue = (v) => dateText(alphaOut(v));
import { EmptyState } from "./EmptyState.jsx";
import { LayoutToolbar, useTableLayout } from "./TableLayouts.jsx";
import { clearNavFilter, peekNavFilter } from "../utils/navFilter.js";
import {
  additive,
  amountNumber,
  amountText,
  columnValue,
  groupRows,
  isAmount,
  required,
  recentColumnKey,
  sortRows,
  totalText,
} from "../tables/layout.js";

const illustrationFor = (name) =>
  /customer|onboarding/i.test(name)
    ? "customers"
    : /collateral|pledge|securit/i.test(name)
      ? "collateral"
      : /drawdown|disburse|loan/i.test(name)
        ? "drawdown"
        : /sanction|application|proposal|facilit/i.test(name)
          ? "approval"
          : "empty";
const numeric = (c) => c.numeric ?? (isAmount(c) || /₹/.test(c.label));
const blank = (v) => v == null || v === "" || v === "—" || v === "–";
/* A cell that reads as zero: 0, "0", "0.00", "₹0", "0%". */
const zeroText = (v) => v === 0 || (typeof v === "string" && /^\s*(₹|INR\s*)?0+(\.0+)?\s*%?\s*$/.test(v));
const hasData = (c, rows) =>
  c.keep ||
  required(c) ||
  !rows.length ||
  (c.render && !rows.some((r) => Object.hasOwn(r, c.key))) ||
  rows.some((r) => !blank(columnValue(c, r)));
/* A long text value on one line (human, 2026-10-29): clipped with "…" past --cell-clip, its
   full text on hover (title) and still in the page for screen readers; the row's preview
   shows it whole. Numbers, dates, IDs and statuses are short and never clipped. */
const LONG_TEXT = 48;
const clipped = (v) =>
  typeof v === "string" && v.length > LONG_TEXT ? (
    <span className="cell-clip" title={v}>
      {v}
    </span>
  ) : (
    v
  );
const whole = (v) =>
  typeof v === "number" ||
  (typeof v === "string" && (v.length <= 20 || !/\s/.test(v)));

export function Table({
  cols: allCols,
  rows,
  name = "Records",
  layoutId,
  onRow,
  filterKey,
  filters = [],
  filterLabel = "statuses",
  filterColumns = [],
  exportLabel = false,
  initialFilter = "",
  plain = false,
  initialPageSize,
  initialSort = [],
  showSearch = true,
  tableClassName = "",
  emptyMessage,
  rowKey,
  /* A class for a row (r → string), to highlight one: the Loan Closure page's rows with an excess. */
  rowClass,
  grouping = true,
  units = true,
  cycleSort = false,
  /* One toolbar row (search, count, layout, export, `toolsAction`) and tighter rows: every
     table's standard (human, 2026-10-28), so the screens need less vertical scrolling. */
  compact = true,
  /* The Layout picker and its controls; a table that has no use for them (a drill-down list) turns them off. */
  layoutControls = true,
  toolsAction = null,
  /* A screen's own filters (pick lists, a date, a search), placed in the same toolbar row. */
  toolsFilters = null,
  /* No longer drawn (human, 2026-11-12: the top bar's Refresh reads the same workspace); still
     accepted so the screens that pass them need no change. */
  // eslint-disable-next-line no-unused-vars
  refresh,
  // eslint-disable-next-line no-unused-vars
  onRefresh,
  /* Rows under parent rows, opened and closed one by one, after the Limit Monitoring tree
     (human, 2026-11-12; tables/tree.jsx): { of, label, noun, repeat }. Off without it; a layout's
     own subtotals take its place while they are set. Search, filters, sorting and the export
     (flat lines) work on the rows as before. */
  tree = null,
  /* A loader (a node) shown in the table's own body, under its header, while the rows are read: the screen's
     loader is not drawn above the table. Nothing else is drawn there while it is set. */
  loading = null,
}) {
  /* A filter the Overview carried here for this table (utils/navFilter.js), applied as the table opens. */
  const preset = useRef(peekNavFilter(name)).current;
  useEffect(() => {
    if (preset) clearNavFilter(name);
  }, []);
  const [columnFilters, setColumnFilters] = useState(preset?.columns || {}),
    [search, setSearch] = useState(preset?.search || ""),
    [filter, setFilter] = useState(initialFilter || preset?.filter || ""),
    [page, setPage] = useState(0),
    /* Rows per page: the caller's, else the standard layout's (2026-11-23), else 8. The standard's applies
       until the user sets a size here. */
    [size, setSize] = useState(() => initialPageSize ?? serverStandard()?.pageSize ?? 8),
    sizeTouched = useRef(false),
    [collapsed, setCollapsed] = useState(new Set()),
    // The tree's parents closed by the user (all open at first, as Limit Monitoring's).
    [treeClosed, setTreeClosed] = useState(() => new Set());
  const originalLink =
    allCols.find((c) => c.link) || allCols.find((c) => !required(c));
  const available = allCols.filter(
    (c) => c === originalLink || hasData(c, rows),
  );
  const id = `${typeof window !== "undefined" ? window.location.pathname + window.location.hash.split("?")[0] : ""}:${layoutId || name}`;
  const control = useTableLayout(id, allCols, {
    columns: available.map((c) => c.key),
    sort: initialSort,
  });
  const layout = {
    ...control.layout,
    subtotals: grouping ? control.layout.subtotals : [],
    unit: units ? control.layout.unit : "actual",
  };
  const cols = control.shown;
  const linkCol =
    cols.find((c) => c.key === originalLink?.key) ||
    cols.find((c) => !required(c));
  // The standard's rows per page, once it arrives, unless the caller sets one or the user has (2026-11-23).
  useEffect(
    () =>
      onServerLayouts(() => {
        const p = serverStandard()?.pageSize;
        if (p && initialPageSize == null && !sizeTouched.current) setSize(p);
      }),
    [initialPageSize],
  );
  useEffect(() => {
    setPage(0);
    setCollapsed(new Set());
  }, [
    search,
    filter,
    columnFilters,
    rows.length,
    JSON.stringify(layout),
    size,
  ]);
  const filtered = rows.filter(
    (r) =>
      (!filter || String(r[filterKey]) === filter) &&
      Object.entries(columnFilters).every(
        ([key, value]) => !value || String(r[key] ?? "") === value,
      ) &&
      (!search ||
        allCols.some((c) =>
          String(columnValue(c, r) ?? "")
            .toLowerCase()
            .includes(search.toLowerCase()),
        )),
  );
  /* Latest first until a sort is chosen (a date column, descending); a tree or grouped table keeps its own order. */
  const recent = !layout.sort.length && !layout.subtotals.length && !tree ? recentColumnKey(allCols, filtered) : null;
  const list = sortRows(filtered, allCols, recent ? { ...layout, sort: [{ col: recent, desc: true }] } : layout);
  const grouped = layout.subtotals.length > 0;
  const groups = grouped ? groupRows(list, allCols, layout.subtotals) : [];
  const treed = !!tree && !grouped;
  const branches = treed ? treeGroups(list, tree.of) : [];
  const count = grouped ? groups.length : treed ? branches.length : list.length,
    pageSize = plain ? Math.max(1, count) : size;
  const pages = Math.max(1, Math.ceil(count / pageSize)),
    current = Math.min(page, pages - 1);
  const amountCols = cols.filter(additive),
    hasTotals = amountCols.length > 0;
  const labelCol = cols.find((c) => !additive(c))?.key;
  const labelFor = (c) =>
    c.label +
    (isAmount(c) && layout.unit !== "actual" ? ` (${layout.unit})` : "");
  const totalCells = (records, label) => (
    <>
      {treed && <td aria-hidden="true" />}
      {cols.map((c, i) => (
        <td key={c.key} className={numeric(c) ? "numeric" : undefined}>
          {c.key === labelCol ? (
            label
          ) : additive(c) ? (
            <>
              {!labelCol && i === 0 && (
                <span className="table-total-label">{label}</span>
              )}
              {totalText(
                allCols.find((x) => x.key === c.key),
                records,
                layout.unit,
              )}
            </>
          ) : (
            ""
          )}
        </td>
      ))}
    </>
  );
  const row = (r, i, leaf) => (
    <tr
      key={rowKey ? rowKey(r) : r.id || i}
      style={{ "--row": i }}
      className={[leaf && "lm-line" + (leaf.last ? " last" : ""), rowClass?.(r)].filter(Boolean).join(" ") || undefined}
    >
      {/* A leaf: the branch line down from its parent (LimitTree's). */}
      {leaf && <td className="lm-branch" aria-hidden="true" />}
      {cols.map((c) => {
        // What the parent already shows is not repeated on each leaf.
        if (leaf && tree.repeat?.includes(c.key)) return <td key={c.key} />;
        const source = allCols.find((x) => x.key === c.key);
        const raw = columnValue(source, r);
        let value =
          isAmount(source) &&
          layout.unit !== "actual" &&
          !blank(raw) &&
          Number.isFinite(Number(raw))
            ? amountText(source, raw, layout.unit)
            : c.render
              ? shownValue(c.render(r))
              : shownValue(r[c.key]);
        // A figure of 0 reads blank (human, 2026-11-03); the export keeps it.
        if (numeric(c) && typeof value !== "object" && zeroText(value)) value = "";
        return (
          <td
            key={c.key}
            className={
              [
                numeric(c) && "numeric",
                c.wrap && "wrap",
                !c.wrap && whole(value) && "nowrap",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
          >
            {c.key === linkCol?.key && onRow ? (
              <button
                type="button"
                className="table-link"
                aria-label={"Open " + (r.name || r.id || "record")}
                data-tip="Open details"
                onClick={() => onRow(r)}
              >
                {value}
              </button>
            ) : c.wrap ? (
              value
            ) : (
              clipped(value)
            )}
          </td>
        );
      })}
    </tr>
  );
  const isOpen = (g) =>
    layout.collapsed ? collapsed.has(g.key) : !collapsed.has(g.key);
  const renderGroups = (items) =>
    items.map((g, i) =>
      g.row ? (
        row(g.row, i)
      ) : (
        <React.Fragment key={g.key}>
          <tr className="table-group">
            <td colSpan={cols.length}>
              <button
                type="button"
                className="text-button"
                aria-expanded={isOpen(g)}
                style={{ paddingLeft: g.depth * 14 }}
                onClick={() =>
                  setCollapsed((old) => {
                    const next = new Set(old);
                    if (next.has(g.key)) next.delete(g.key);
                    else next.add(g.key);
                    return next;
                  })
                }
              >
                {!isOpen(g) ? (
                  <ChevronRight size={13} />
                ) : (
                  <ChevronDown size={13} />
                )}{" "}
                {layout.headers[g.col] ||
                  allCols.find((c) => c.key === g.col)?.label}
                : {g.value || "Not specified"}{" "}
                <span className="muted">({g.rows.length})</span>
              </button>
            </td>
          </tr>
          {isOpen(g) && renderGroups(g.children)}
          <tr className="table-subtotal">
            {totalCells(g.rows, `${g.value || "Not specified"} subtotal`)}
          </tr>
        </React.Fragment>
      ),
    );
  /* The tree's parent row: its toggle, its label across the columns up to the first amount,
     then each amount column's total of its leaves (LimitTree's facility row). */
  const treeOpen = (b) => !treeClosed.has(b.key);
  const toggleBranch = (key) =>
    setTreeClosed((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const firstAmount = cols.findIndex(additive);
  const labelSpan = firstAmount < 0 ? cols.length : Math.max(1, firstAmount);
  const renderTree = (items) =>
    items.map((b) => {
      const open = treeOpen(b);
      return (
        <React.Fragment key={b.key}>
          <tr className="lm-facility table-tree-parent" data-group={b.key}>
            <td className="lm-toggle">
              <button
                type="button"
                className="icon-button"
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} the ${b.rows.length} ${name.toLowerCase()} rows of this ${tree.noun?.[0] || "group"}`}
                onClick={() => toggleBranch(b.key)}
              >
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
            </td>
            <td colSpan={labelSpan}>{tree.label(b)}</td>
            {cols.slice(labelSpan).map((c) => (
              <td key={c.key} className={numeric(c) ? "numeric" : undefined}>
                {additive(c) && <b>{totalText(allCols.find((x) => x.key === c.key), b.rows, layout.unit)}</b>}
              </td>
            ))}
          </tr>
          {open && b.rows.map((r, i) => row(r, i, { last: i === b.rows.length - 1 }))}
        </React.Fragment>
      );
    });
  const pageBranches = treed ? branches.slice(current * pageSize, (current + 1) * pageSize) : [];
  const allBranchesOpen = pageBranches.every(treeOpen);
  function exportRows() {
    const out = [],
      fields = cols.filter((c) => !required(c) || c.exportable);
    const exportLabelCol = fields.find((c) => !additive(c))?.key;
    const summary = (records, label) =>
      Object.fromEntries(
        fields.map((c, i) => [
          c.key,
          c.key === exportLabelCol
            ? label
            : additive(c)
              ? `${!exportLabelCol && i === 0 ? label + ": " : ""}${totalText(
                  allCols.find((x) => x.key === c.key),
                  records,
                  layout.unit,
                )}`
              : "",
        ]),
      );
    const detail = (r) =>
      Object.fromEntries(
        fields.map((c) => {
          const source = allCols.find((x) => x.key === c.key),
            v = columnValue(source, r);
          return [
            c.key,
            isAmount(source) && !blank(v) && Number.isFinite(Number(v))
              ? amountNumber(source, v, layout.unit)
              : v,
          ];
        }),
      );
    const collect = (items) => {
      for (const g of items) {
        if (g.row) {
          if (!layout.collapsed) out.push(detail(g.row));
        } else {
          collect(g.children);
          out.push(summary(g.rows, `${g.value || "Not specified"} subtotal`));
        }
      }
    };
    if (grouped) collect(groups);
    else out.push(...list.map(detail));
    if (hasTotals) out.push(summary(list, "Totals"));
    csv(
      name,
      fields.map((c) => ({ ...c, label: labelFor(c), export: undefined })),
      out,
    );
  }
  return (
    <div
      className={`data-table${plain ? " plain" : ""}${compact ? " compact" : ""}${layout.density === "comfortable" ? " layout-comfortable" : ""}`}
    >
      {!plain && (
        <>
          <div className="table-tools">
            {showSearch && (
              /* As wide as its placeholder (12px text, about 7px a character, plus the icon and padding), so
                 "Search payments to be posted…" is not cut off; tableLayouts.css clamps it. */
              <div className="search" style={{ "--search-w": `${Math.round(("Search " + name + "…").length * 7 + 50)}px` }}>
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
            )}
            {toolsFilters}
            {filters.length > 0 && (
              <SearchSelect
                aria-label={
                  filterLabel === "statuses"
                    ? "Filter status"
                    : "Filter " + filterLabel
                }
                className={filter ? "is-set" : undefined}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">All {filterLabel}</option>
                {filters.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </SearchSelect>
            )}
            {filterColumns.map((key) => (
              <SearchSelect
                key={key}
                aria-label={
                  "Filter " + (allCols.find((c) => c.key === key)?.label || key)
                }
                className={columnFilters[key] ? "is-set" : undefined}
                value={columnFilters[key] || ""}
                onChange={(e) =>
                  setColumnFilters({ ...columnFilters, [key]: e.target.value })
                }
              >
                <option value="">
                  All {allCols.find((c) => c.key === key)?.label || key}
                </option>
                {[...new Set(rows.map((r) => String(r[key] ?? "")))]
                  .filter(Boolean)
                  .sort()
                  .map((v) => (
                    <option key={v}>{v}</option>
                  ))}
              </SearchSelect>
            ))}
            {(search ||
              filter ||
              Object.values(columnFilters).some(Boolean)) && (
              <button
                type="button"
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
            <span className="table-count">
              {list.length} {compact ? "Records" : "records"}
              {treed && ` · ${branches.length} ${branches.length === 1 ? tree.noun?.[0] || "group" : tree.noun?.[1] || "groups"}`}
            </span>
            {treed && branches.length > 0 && (
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  setTreeClosed((old) => {
                    const next = new Set(old);
                    for (const b of pageBranches) allBranchesOpen ? next.add(b.key) : next.delete(b.key);
                    return next;
                  })
                }
              >
                {allBranchesOpen ? "Collapse all" : "Expand all"}
              </button>
            )}
            {/* Layout, Export and the screen's own action at the right (human, 2026-11-12);
                search to the record count stay at the left. No Refresh of the table's own: the
                top bar's Refresh reads the same workspace again. */}
            <div className="table-tools-end">
              {compact && layoutControls && <LayoutToolbar control={control} grouping={grouping} units={units} inline rowsPerPage={size} />}
              <button
                type="button"
                className={exportLabel ? "button secondary small" : "icon-button"}
                data-tip="Export filtered records and totals with the current layout"
                aria-label={"Export " + name}
                onClick={exportRows}
              >
                <Download size={16} />
                {exportLabel && "Export"}
              </button>
              {toolsAction}
            </div>
          </div>
          {!compact && layoutControls && <LayoutToolbar control={control} grouping={grouping} units={units} rowsPerPage={size} />}
        </>
      )}
      <div
        className="table-wrap"
        tabIndex={0}
        role="region"
        aria-label={name + " table"}
      >
        <table aria-label={name} className={tableClassName || undefined}>
          <thead>
            <tr>
              {treed && <th className="lm-toggle" aria-label="Open" />}
              {cols.map((c) => {
                const sort = layout.sort.find((s) => s.col === c.key);
                return (
                  <th
                    key={c.key}
                    className={numeric(c) ? "numeric" : undefined}
                    aria-sort={
                      sort ? (sort.desc ? "descending" : "ascending") : "none"
                    }
                  >
                    {required(c) ? (
                      c.label
                    ) : (
                      <button
                        type="button"
                        className={numeric(c) ? "numeric" : undefined}
                        data-tip={`Sort by ${c.label.toLowerCase()}; click again to reverse`}
                        onClick={() =>
                          cycleSort && sort?.desc
                            ? control.apply({ ...layout, sort: [] })
                            : control.sortBy(c.key)
                        }
                      >
                        {labelFor(c)}
                        {!sort ? (
                          <ArrowUpDown size={12} aria-hidden="true" />
                        ) : sort.desc ? (
                          <ArrowDown
                            size={12}
                            aria-hidden="true"
                            className="sorted"
                          />
                        ) : (
                          <ArrowUp
                            size={12}
                            aria-hidden="true"
                            className="sorted"
                          />
                        )}
                      </button>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {grouped
              ? renderGroups(
                  groups.slice(current * pageSize, (current + 1) * pageSize),
                )
              : treed
                ? renderTree(pageBranches)
                : list
                  .slice(current * pageSize, (current + 1) * pageSize)
                  .map((r, i) => row(r, i))}
          </tbody>
          {hasTotals && list.length > 0 && (
            <tfoot>
              <tr>{totalCells(list, "Totals")}</tr>
            </tfoot>
          )}
        </table>
        {loading ? (
          <div className="table-loading">{loading}</div>
        ) : !list.length && (
          <EmptyState
            compact={plain || compact}
            illustration={illustrationFor(name)}
            title={emptyMessage || `No ${name.toLowerCase()} found.`}
          >
            New records will appear here when you complete the relevant
            workflow.
          </EmptyState>
        )}
      </div>
      {!plain && (
        <footer className="table-footer">
          <span>
            Showing {count ? current * pageSize + 1 : 0}–
            {Math.min((current + 1) * pageSize, count)} of {count}
            {grouped ? " groups" : treed ? ` ${tree.noun?.[1] || "groups"}` : ""}
          </span>
          <div>
            <label>
              Rows{" "}
              {/* Any number of rows from 1 to 500 (custom rows per page, 2026-11-22). */}
              <input
                type="number"
                aria-label="Rows per page"
                min={1}
                max={500}
                step={1}
                value={size}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  sizeTouched.current = true;
                  if (n >= 1) setSize(Math.min(500, n));
                }}
                style={{ width: "4.5em" }}
              />
            </label>
            <button
              type="button"
              className="button secondary small"
              disabled={!current}
              onClick={() => setPage(current - 1)}
            >
              Previous
            </button>
            <span>
              {current + 1} / {pages}
            </span>
            <button
              type="button"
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
