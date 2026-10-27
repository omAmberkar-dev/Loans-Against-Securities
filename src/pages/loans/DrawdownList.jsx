/*
 * Tab 2: the drawdown register, by status (Pending, Approved, Reversed, Rejected: Tabs.jsx
 * StatusTabs), with a global search, per-column filters and sorting.
 * Rows are GET /api/sap/drawdowns records (loanService.js drawdownRows). The Drawdown No (the
 * TRM deal SAP makes on approval) is the link to the drawdown's detail; before approval it
 * reads "Not assigned yet", with why. The Drawdown Request ID is SAP's SrNo; a row SAP has
 * not numbered shows the LAS request it is, marked as such, never an invented
 * number.
 */
import React, { useEffect, useState } from "react";
import { ArrowUpDown, Search } from "lucide-react";
import { Badge } from "../../components/Badge.jsx";
import { Loader } from "../../components/Loader.jsx";
import { StatusTabs, inStatusTab } from "../../components/Tabs.jsx";
import { Pager } from "./Pager.jsx";
import { INTEREST_CATEGORIES, labelOf } from "./drawdownCodes.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { date } from "../../utils/format.js";

/* [key, label, shown text, kind]. A filter matches the shown text, so dates filter as DD-MM-YYYY. */
const COLS = [
  // SAP's number for the drawdown request (LasDrawdown SrNo), named as the business does.
  ["drawdownNo", "Drawdown Request ID", (r) => r.drawdownNo || r.requestId, "request"],
  // The drawdown's TRM deal, which SAP makes when the checker approves: the link.
  ["transactionNo", "Drawdown No", (r) => r.transactionNo || NOT_ASSIGNED, "link"],
  ["facilityNo", "Facility No", (r) => r.facilityNo, "facility"],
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
  ["action", "Action", () => "", "action"],
];
/* The columns of free text, which wrap (loans.css .ld-wrap); every other value stays whole. */
const WRAPS = ["bpName", "productDesc"];
const sortValue = (key, r) => (key === "drawdownNo" ? r.drawdownNo || r.requestId : r[key]) ?? "";

/* The Drawdown No cell: the link to the drawdown's detail. Every row has one; a drawdown
   SAP has not given its number yet (it does on the checker's approval) says so, and why. */
const NOT_ASSIGNED = "Not assigned yet";
const notAssignedWhy = (r) =>
  r.status === "Rejected" ? "Rejected: SAP gives no Drawdown No" : "SAP assigns it when the checker approves";
function DrawdownNo({ r, onOpen }) {
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Open drawdown ${r.transactionNo || r.drawdownNo || r.requestId}`}
        onClick={() => onOpen(r)}
      >
        {r.transactionNo || NOT_ASSIGNED}
      </button>
      {!r.transactionNo && <small className="ld-sub">{notAssignedWhy(r)}</small>}
    </>
  );
}

/* The Drawdown Request ID cell: SAP's number for the request, as text. */
const RequestId = ({ r }) => (
  <>
    {r.drawdownNo || r.requestId}
    {!r.drawdownNo && <small className="ld-sub">LAS request; no SAP number</small>}
  </>
);

export function DrawdownList({ drawdowns: rows, loading = false, error = "", onOpen, onEdit, active = true }) {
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
  const all = rows.map((r) => ({ ...r, productDesc: r.productDesc || types?.get(r.productType) || "" }));
  const [status, setStatus] = useState("pending");
  const drawdowns = all.filter((r) => inStatusTab(status, r.status));
  // A column with nothing in it on any row is left out (the numbers' columns always stay).
  const shownCols = COLS.filter(
    ([, , show, kind]) => kind === "link" || kind === "request" || kind === "action" || !drawdowns.length || drawdowns.some((r) => !["", "–", "—"].includes(String(show(r) ?? "").trim())),
  );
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
  useEffect(() => setPage(0), [search, cols, size, status]);
  const pages = Math.max(1, Math.ceil(list.length / size)),
    current = Math.min(page, pages - 1);
  const shown = list.slice(current * size, current * size + size);
  const reset = () => {
    setSearch("");
    setCols({});
    setSort({ key: "startDate", dir: -1 });
  };
  const cell = (r, k, show, kind) =>
    kind === "action" ? (
      r.status === "Returned" && r.requestId ? (
        <button type="button" className="button secondary" onClick={() => onEdit(r.record)}>
          Edit &amp; Resubmit
        </button>
      ) : "—"
    ) : kind === "link" ? (
      <DrawdownNo r={r} onOpen={onOpen} />
    ) : kind === "request" ? (
      <RequestId r={r} />
    ) : kind === "status" ? (
      r.status ? <Badge>{r.status}</Badge> : "–"
    ) : kind === "facility" ? (
      r.facilityNo || "–"
    ) : (
      show(r)
    );
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h3>List of Drawdowns</h3>
          <p>Drawdowns as SAP numbers them. Select a Drawdown No to open it.</p>
        </div>
      </header>
      <StatusTabs active={status} onSelect={setStatus} count={(key) => all.filter((r) => inStatusTab(key, r.status)).length} />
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
              {shownCols.map(([k, label, , kind]) => (
                <th key={k} className={kind === "num" ? "numeric" : undefined}>
                  <button onClick={() => setSort({ key: k, dir: sort.key === k ? -sort.dir : 1 })}>
                    {label}
                    <ArrowUpDown size={11} />
                  </button>
                </th>
              ))}
            </tr>
            <tr className="ld-colfilters">
              {shownCols.map(([k, label, , kind]) => (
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
                {shownCols.map(([k, , show, kind]) => (
                  <td key={k} className={kind === "num" ? "numeric" : WRAPS.includes(k) ? "ld-wrap" : undefined}>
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
