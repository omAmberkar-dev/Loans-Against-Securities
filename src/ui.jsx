import React, { useEffect, useRef, useState } from "react";
import { X, Search, ArrowUpDown, Download } from "lucide-react";
export const money = (n) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n || 0);
/*
 * Table amounts, without the currency symbol.
 *
 * Every figure in this application is INR, so repeating the symbol down a column adds
 * a glyph per row and buys nothing; the column header carries the unit instead. Same
 * grouping and two decimals as `money`, so a column set in tabular numerals still
 * aligns on the decimal point. `money` stays for single prominent figures — stat
 * tiles, dialog detail rows, downloadable documents — where the symbol is the label.
 */
export const num = (n) =>
  new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n || 0);
export const compact = (n) =>
  n >= 1e7
    ? `₹${(n / 1e7).toFixed(2)} Cr`
    : n >= 1e5
      ? `₹${(n / 1e5).toFixed(2)} L`
      : money(n);
export const day = () => new Date().toISOString().slice(0, 10);
/*
 * Dates are DISPLAYED as DD-MM-YYYY and stored, sent and compared as ISO YYYY-MM-DD.
 * That split is deliberate, not an oversight: server/domain.mjs compares dates as plain
 * strings — `c.expiry >= today()`, the accrual cursor, the margin cure deadline — which
 * only orders correctly while the stored value is ISO. Formatting on the way out is the
 * only safe place to do this.
 *
 * Accepts a bare date or a full ISO timestamp (the audit trail stores the latter), and
 * hands back anything it does not recognise untouched rather than inventing a date.
 */
export const date = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === "string" ? v : "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : v || "—";
};
/* The same value with the clock kept, for the audit trail. */
export const dateTime = (v) => {
  if (typeof v !== "string") return "—";
  const [d, rest] = v.split("T");
  return rest ? `${date(d)} ${rest.slice(0, 5)}` : date(d);
};
export async function api(path, payload) {
  const r = await fetch("/api" + path, {
    credentials: "same-origin",
    ...(payload
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      : {}),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}
export function Badge({ children }) {
  const t = String(children);
  const tone =
    /Verified|Active|Approved|Paid|Pledged|Resolved|Completed|Clear|Ready|Regular|Posted/.test(
      t,
    )
      ? "green"
      : /Rejected|Shortfall|Duplicate|Overdue|Margin call/.test(t)
        ? "red"
        : /Pending|review|Notice|Draft|approval|Unpaid|assessment/.test(t)
          ? "amber"
          : "blue";
  return (
    <span className={"badge " + tone}>
      <i />
      {children}
    </span>
  );
}
export function Button({ children, secondary = false, danger = false, ...p }) {
  return (
    <button
      className={
        "button" + (secondary ? " secondary" : "") + (danger ? " danger" : "")
      }
      {...p}
    >
      {children}
    </button>
  );
}
export function Panel({ title, subtitle, action, children, className = "" }) {
  return (
    <section className={"panel " + className}>
      <header className="panel-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Field({ label, children, ...props }) {
  return (
    <label className="field">
      <span>
        {label}
        {props.required && <em> *</em>}
      </span>
      {children || <input {...props} />}
    </label>
  );
}
export function csv(name, cols, rows) {
  const esc = (x) =>
    '"' +
    String(x ?? "")
      .replace(/^[=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const text = [
    cols.map((c) => esc(c.label)).join(","),
    ...rows.map((r) =>
      cols.map((c) => esc(c.export ? c.export(r) : r[c.key])).join(","),
    ),
  ].join("\r\n");
  download(name + ".csv", "\uFEFF" + text, "text/csv;charset=utf-8");
}
export function download(name, text, type = "text/plain") {
  const u = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
/*
 * A money column, right-aligned and set in tabular numerals so the digits line up down
 * the column. Detected from the header rather than declared per column: every amount
 * column in this application carries its unit as "(₹)" in the label, which is also what
 * tells a reader the cell is a figure. `numeric: true` marks a column that is a figure
 * without being an amount (a count, a rate); `numeric: false` opts one out.
 */
const numeric = (c) => c.numeric ?? /\(₹\)/.test(c.label);
/*
 * A row opens from its first cell — the id, reference or name that identifies it. There
 * is no separate "View" column: the same click, in the place the eye already is.
 */
export function Table({
  cols,
  rows,
  name = "Records",
  onRow,
  filterKey,
  filters = [],
  filterColumns = [],
  exportLabel = false,
}) {
  const [columnFilters, setColumnFilters] = useState({});
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState(""),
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
  const pages = Math.max(1, Math.ceil(list.length / 8));
  const current = Math.min(page, pages - 1);
  return (
    <div className="data-table">
      <div className="table-tools">
        <div className="search">
          <Search size={15} />
          <input
            aria-label={"Search " + name}
            placeholder={"Search " + name.toLowerCase() + "…"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {filters.length > 0 && (
          <select
            aria-label="Filter status"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All statuses</option>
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
          className={exportLabel ? "button secondary" : "icon-button"}
          title="Export CSV"
          aria-label={"Export " + name}
          onClick={() => csv(name, cols, list)}
        >
          <Download size={16} />
          {exportLabel && "Export"}
        </button>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} className={numeric(c) ? "numeric" : undefined}>
                  <button
                    className={numeric(c) ? "numeric" : undefined}
                    onClick={() =>
                      setSort({
                        key: c.key,
                        dir: sort?.key === c.key ? -sort.dir : 1,
                      })
                    }
                  >
                    {c.label}
                    <ArrowUpDown size={11} />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.slice(current * 8, current * 8 + 8).map((r, i) => (
              <tr key={r.id || i}>
                {cols.map((c, j) => (
                  <td
                    key={c.key}
                    className={
                      [numeric(c) && "numeric", c.wrap && "wrap"]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                  >
                    {j === 0 && onRow ? (
                      <button
                        className="table-link"
                        aria-label={"Open " + (r.name || r.id || "record")}
                        onClick={() => onRow(r)}
                      >
                        {c.render ? c.render(r) : r[c.key]}
                      </button>
                    ) : c.render ? (
                      c.render(r)
                    ) : (
                      r[c.key]
                    )}
                  </td>
                ))}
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
          <div className="empty">
            No {name.toLowerCase()} found.
            <small>
              New records will appear here when you complete the relevant
              workflow.
            </small>
          </div>
        )}
      </div>
      <footer className="table-footer">
        <span>
          Showing {list.length ? current * 8 + 1 : 0}–
          {Math.min((current + 1) * 8, list.length)} of {list.length}
        </span>
        <div>
          <button disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <span>
            {current + 1} / {pages}
          </span>
          <button
            disabled={current >= pages - 1}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      </footer>
    </div>
  );
}
export function Modal({ title, subtitle, onClose, children, wide = false }) {
  const ref = useRef();
  useEffect(() => {
    const old = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = setTimeout(
      () => ref.current?.querySelector("input,select,button")?.focus(),
      0,
    );
    function key(e) {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        const nodes = [
          ...ref.current.querySelectorAll(
            "button,input,select,textarea,a[href]",
          ),
        ].filter((x) => !x.disabled);
        const first = nodes[0],
          last = nodes.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(timer);
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", key);
      old?.focus();
    };
  }, []);
  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        className={"modal " + (wide ? "wide" : "")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={21} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
export function Form({
  fields,
  initial = {},
  onSubmit,
  onClose,
  submit = "Save",
}) {
  const [values, setValues] = useState(() =>
      Object.fromEntries(
        fields.map((f) => [
          f.name,
          initial[f.name] ?? f.default ?? (f.type === "checkbox" ? false : ""),
        ]),
      ),
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit(values);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save}>
      <div className="modal-body">
        <div className="form-grid">
          {fields.map((f) => (
            <Field
              key={f.name}
              label={f.label}
              required={f.required !== false && f.type !== "checkbox"}
            >
              {f.options ? (
                <select
                  value={values[f.name]}
                  required={f.required !== false}
                  onChange={(e) =>
                    setValues({ ...values, [f.name]: e.target.value })
                  }
                >
                  <option value="">Select…</option>
                  {f.options.map((o) => (
                    <option key={o.value ?? o} value={o.value ?? o}>
                      {o.label ?? o}
                    </option>
                  ))}
                </select>
              ) : f.type === "textarea" ? (
                <textarea
                  rows="3"
                  value={values[f.name]}
                  onChange={(e) =>
                    setValues({ ...values, [f.name]: e.target.value })
                  }
                />
              ) : (
                <input
                  type={f.type || "text"}
                  /* Figures are entered right-aligned, the way they are read back. */
                  className={f.type === "number" ? "amount" : undefined}
                  step={f.step || "any"}
                  min={f.min}
                  max={f.max}
                  required={f.required !== false && f.type !== "checkbox"}
                  checked={f.type === "checkbox" ? values[f.name] : undefined}
                  value={f.type !== "checkbox" ? values[f.name] : undefined}
                  onChange={(e) =>
                    setValues({
                      ...values,
                      [f.name]:
                        f.type === "checkbox"
                          ? e.target.checked
                          : e.target.value,
                    })
                  }
                />
              )}{" "}
              {f.hint && <small>{f.hint}</small>}
            </Field>
          ))}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy}>{busy ? "Saving…" : submit}</Button>
      </footer>
    </form>
  );
}
