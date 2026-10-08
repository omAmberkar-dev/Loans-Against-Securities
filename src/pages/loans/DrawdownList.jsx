/* Tab 2: the drawdown register, with a global search, per-column filters and sorting. */
import React, { useEffect, useState } from "react";
import { ArrowUpDown, Search } from "lucide-react";
import { Pager } from "./Pager.jsx";
import { INTEREST_CATEGORIES, labelOf } from "./drawdownCodes.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { date } from "../../utils/format.js";

/* [key, label, shown text, kind]. A filter matches the shown text, so dates filter as DD-MM-YYYY. */
const COLS = [
  ["txnNo", "Drawdown Txn No", (r) => r.txnNo, "link"],
  ["facilityNo", "Facility No", (r) => r.facilityNo],
  ["bp", "BP", (r) => r.bp],
  ["bpName", "BP Name", (r) => r.bpName],
  ["productType", "Product Type", (r) => r.productType],
  ["productDesc", "Product Description", (r) => r.productDesc || ""],
  ["startDate", "Start Date", (r) => date(r.startDate), "date"],
  ["endDate", "End Date", (r) => date(r.endDate), "date"],
  ["amount", "Drawdown Amount", (r) => fmtAmount(r.amount, r.currency), "num"],
  ["currency", "Currency", (r) => r.currency],
  ["interestCategory", "Fixed / Variable", (r) => labelOf(INTEREST_CATEGORIES, r.interestCategory)],
];
const sortValue = (key, r) => r[key] ?? "";

export function DrawdownList({ drawdowns: rows }) {
  // Each row's product description from SAP's product types (none until they load).
  const [types, setTypes] = useState(new Map());
  useEffect(() => {
    loadProductTypes().then(
      (list) => setTypes(new Map(list.map((p) => [p.value, p.description]))),
      () => {},
    );
  }, []);
  const drawdowns = rows.map((r) => ({ ...r, productDesc: r.productDesc || types.get(r.productType) || "" }));
  const [search, setSearch] = useState(""),
    [cols, setCols] = useState({}),
    [size, setSize] = useState(20),
    [sort, setSort] = useState({ key: "startDate", dir: -1 }),
    [page, setPage] = useState(0);
  const has = (text, q) => String(text).toLowerCase().includes(q.trim().toLowerCase());
  const list = drawdowns
    .filter(
      (r) =>
        (!search || COLS.some(([, , show]) => has(show(r), search))) &&
        COLS.every(([k, , show]) => !cols[k] || has(show(r), cols[k])),
    )
    .sort((a, b) => {
      const x = sortValue(sort.key, a),
        y = sortValue(sort.key, b);
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  useEffect(() => setPage(0), [search, cols, size]);
  const pages = Math.max(1, Math.ceil(list.length / size)),
    current = Math.min(page, pages - 1);
  const shown = list.slice(current * size, current * size + size);
  const reset = () => {
    setSearch("");
    setCols({});
    setSort({ key: "startDate", dir: -1 });
  };
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h3>List of Drawdowns</h3>
          <p>Transaction register with column filters, sorting and pagination.</p>
        </div>
      </header>
      <div className="ld-filters">
        <div className="search">
          <Search size={15} />
          <input aria-label="Search drawdowns" placeholder="Search all columns" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="ld-rows">
          Rows
          <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))}>
            {[10, 20, 50, 100].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button className="button secondary" onClick={reset}>
          RESET FILTERS
        </button>
      </div>
      <div className="table-wrap">
        <table className="ld-table">
          <thead>
            <tr>
              {COLS.map(([k, label, , kind]) => (
                <th key={k} className={kind === "num" ? "numeric" : undefined}>
                  <button onClick={() => setSort({ key: k, dir: sort.key === k ? -sort.dir : 1 })}>
                    {label}
                    <ArrowUpDown size={11} />
                  </button>
                </th>
              ))}
            </tr>
            <tr className="ld-colfilters">
              {COLS.map(([k, label, , kind]) => (
                <th key={k}>
                  <input
                    aria-label={"Filter " + label}
                    placeholder={kind === "date" ? "DD-MM-YYYY" : "Filter"}
                    value={cols[k] || ""}
                    onChange={(e) => setCols({ ...cols, [k]: e.target.value })}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.txnNo}>
                {COLS.map(([k, , show, kind]) => (
                  <td key={k} className={kind === "num" ? "numeric" : undefined}>
                    {kind === "link" ? <span className="ld-link">{show(r)}</span> : show(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <div className="empty">No drawdowns found.</div>}
      </div>
      <footer className="ld-foot">
        <span>
          {list.length} drawdown{list.length === 1 ? "" : "s"}
        </span>
        <Pager page={current} pages={pages} onPage={setPage} />
      </footer>
    </section>
  );
}
