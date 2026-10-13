/*
 * Tab 2: the drawdown register, with a global search, per-column filters and sorting.
 * Rows are GET /api/sap/drawdowns records (loanService.js drawdownRows). The Drawdown No
 * is SAP's SrNo and opens that drawdown's detail; a row SAP has not numbered (simulation)
 * shows the LAS request it is, marked as such, never an invented number.
 */
import React, { useEffect, useState } from "react";
import { ArrowUpDown, Search } from "lucide-react";
import { Badge } from "../../components/Badge.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Pager } from "./Pager.jsx";
import { INTEREST_CATEGORIES, labelOf } from "./drawdownCodes.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { date } from "../../utils/format.js";

/* [key, label, shown text, kind]. A filter matches the shown text, so dates filter as DD-MM-YYYY. */
const COLS = [
  ["drawdownNo", "Drawdown No", (r) => r.drawdownNo || r.requestId, "link"],
  ["transactionNo", "TRM Deal No", (r) => r.transactionNo || "–"],
  ["facilityNo", "Facility No", (r) => r.facilityNo],
  ["bp", "BP", (r) => r.bp],
  ["bpName", "BP Name", (r) => r.bpName],
  ["productType", "Product Type", (r) => r.productType],
  ["productDesc", "Product Description", (r) => r.productDesc || ""],
  ["startDate", "Start Date", (r) => date(r.startDate), "date"],
  ["endDate", "End Date", (r) => date(r.endDate), "date"],
  ["amount", "Drawdown Amount", (r) => (r.amount == null ? "–" : fmtAmount(r.amount, r.currency || "INR")), "num"],
  ["currency", "Currency", (r) => r.currency],
  ["interestCategory", "Fixed / Variable", (r) => labelOf(INTEREST_CATEGORIES, r.interestCategory)],
  ["status", "Status", (r) => r.status, "status"],
];
const sortValue = (key, r) => (key === "drawdownNo" ? r.drawdownNo || r.requestId : r[key]) ?? "";

/* The Drawdown No cell: a link to the drawdown's detail, SAP's number in it. */
function DrawdownNo({ r, onOpen }) {
  const sap = !!r.drawdownNo;
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Open drawdown ${r.drawdownNo || r.requestId}`}
        onClick={() => onOpen(r)}
      >
        {r.drawdownNo || r.requestId}
      </button>
      {!sap && <small className="ld-sub">LAS request; no SAP number</small>}
    </>
  );
}

export function DrawdownList({ drawdowns: rows, loading = false, error = "", onOpen, active = true }) {
  // Each row's product description from SAP's product types (none until they load),
  // read once the tab is first shown.
  const [types, setTypes] = useState(null);
  useEffect(() => {
    if (!active || types) return;
    loadProductTypes().then(
      (list) => setTypes(new Map(list.map((p) => [p.value, p.description]))),
      () => {},
    );
  }, [active, types]);
  const drawdowns = rows.map((r) => ({ ...r, productDesc: r.productDesc || types?.get(r.productType) || "" }));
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
  const cell = (r, k, show, kind) =>
    kind === "link" ? <DrawdownNo r={r} onOpen={onOpen} /> : kind === "status" ? (r.status ? <Badge>{r.status}</Badge> : "–") : show(r);
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h3>List of Drawdowns</h3>
          <p>Drawdowns as SAP numbers them. Select a Drawdown No to open it.</p>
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
      {error && (
        <div className="error" role="alert">
          The drawdowns could not be loaded: {error}
        </div>
      )}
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
              <tr key={r.id}>
                {COLS.map(([k, , show, kind]) => (
                  <td key={k} className={kind === "num" ? "numeric" : undefined}>
                    {cell(r, k, show, kind)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {loading ? (
          <p className="ld-busy">
            <Loader label="Loading drawdowns" /> Loading drawdowns…
          </p>
        ) : (
          !list.length && <div className="empty">No drawdowns found.</div>
        )}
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
