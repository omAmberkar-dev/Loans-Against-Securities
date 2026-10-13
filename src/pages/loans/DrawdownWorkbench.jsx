/* Tab 1: every facility, one row each, with a "+ Drawdown" action. Every facility's
   Facility No (SAP's facility number, the Sanction No) is a link (onFacility): to its LAS application when it has one,
   else to a read-only note of SAP's row and why LAS has no application for it, which the
   row also says under the number. The BP is plain text. */
import React, { useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Pager } from "./Pager.jsx";
import { bucketOf, fmtAmount, pctText, statusOf, utilisationPct } from "./loanRules.js";
import { date } from "../../utils/format.js";
import { NO_APPLICATION } from "../../modals/details/facility.jsx";
import { NO_FACILITY } from "../../tables/facilityNo.jsx";
import { CompanyCode } from "../../components/SapName.jsx";

const pillTone = { "EXPIRING SOON": "amber", EXPIRED: "red", ACTIVE: "green" };
const blank = { q: "", txn: "", co: "", status: "", bucket: "" };
const HEAD = ["#", "Co.Code", "Facility No", "BP", "BP Name", "Start Date", "End Date", "Limit Amount", "Curr", "Utilised", "Available", "Utilisation %", "Bucket", "Status", "Action"];

export function DrawdownWorkbench({ rows, onDrawdown, onFacility }) {
  const [f, setF] = useState(blank),
    [size, setSize] = useState(10),
    [page, setPage] = useState(0);
  const all = useMemo(
    () =>
      rows.map((r) => ({
        ...r,
        // The maker page's figure (drawing power, net of pending drawdowns) when it has one.
        available: r.available ?? r.limit - r.utilised,
        pct: utilisationPct(r.limit, r.utilised),
        bucket: bucketOf(r.startDate, r.endDate),
        status: statusOf(r.endDate),
      })),
    [rows],
  );
  const q = f.q.trim().toLowerCase();
  const list = all.filter(
    (r) =>
      (!q || `${r.bp} ${r.bpName}`.toLowerCase().includes(q)) &&
      (!f.txn || r.facilityNo.toLowerCase().includes(f.txn.trim().toLowerCase())) &&
      (!f.co || r.coCode === f.co) &&
      (!f.status || r.status === f.status) &&
      (!f.bucket || r.bucket === f.bucket),
  );
  useEffect(() => setPage(0), [f, size]);
  const pages = Math.max(1, Math.ceil(list.length / size)),
    current = Math.min(page, pages - 1),
    shown = list.slice(current * size, current * size + size);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const options = (key) => [...new Set(all.map((r) => r[key]))].filter(Boolean).sort();

  /* Totals are in INR: the rows are in more than one currency and there is no rate to
     convert with, so other currencies are left out of every sum. */
  const sum = (rs, k) => rs.filter((r) => r.currency === "INR").reduce((s, r) => s + r[k], 0);
  const inr = (rs) => ({ limit: sum(rs, "limit"), used: sum(rs, "utilised"), avail: sum(rs, "available") });
  const t = inr(list),
    whole = inr(all);
  const totalPct = utilisationPct(t.limit, t.used);

  return (
    <>
      <div className="ld-head">
        <div className="ld-summary">
          {[
            ["Total Facilities", all.length],
            ["Total Limit (INR)", fmtAmount(whole.limit)],
            ["Utilised (INR)", fmtAmount(whole.used)],
            ["Available (INR)", fmtAmount(whole.avail)],
          ].map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <b>{v}</b>
            </div>
          ))}
        </div>
      </div>
      <section className="panel">
        <header className="panel-head">
          <div>
            <h3>FACILITY RECORDS</h3>
          </div>
        </header>
        <div className="ld-filters">
          <div className="search">
            <Search size={15} />
            <input aria-label="Search BP or name" placeholder="Search BP / Name" value={f.q} onChange={set("q")} />
          </div>
          <input aria-label="Facility No" placeholder="Facility No" value={f.txn} onChange={set("txn")} />
          <select aria-label="Co.Code" value={f.co} onChange={set("co")}>
            <option value="">Co.Code: All</option>
            {options("coCode").map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <select aria-label="Status" value={f.status} onChange={set("status")}>
            <option value="">Status: All</option>
            {options("status").map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <select aria-label="Bucket" value={f.bucket} onChange={set("bucket")}>
            <option value="">All Buckets</option>
            {options("bucket").map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <button className="button secondary" onClick={() => setF(blank)}>
            RESET
          </button>
        </div>
        <div className="table-wrap">
          <table className="ld-table">
            <thead>
              <tr>
                {HEAD.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={r.id}>
                  <td>{current * size + i + 1}</td>
                  <td>
                    <CompanyCode code={r.coCode} fallback="" />
                  </td>
                  <td>
                    <button type="button" className="table-link" aria-label={`Open facility ${r.facilityNo || r.id}`} onClick={() => onFacility(r)}>
                      {r.facilityNo || NO_FACILITY}
                    </button>
                    {r.facilityDesc && <small className="ld-sub">{r.facilityDesc}</small>}
                    {!r.applicationId && <small className="ld-sub">{NO_APPLICATION}</small>}
                  </td>
                  <td>{r.bp}</td>
                  <td>{r.bpName}</td>
                  <td>{date(r.startDate)}</td>
                  <td>{date(r.endDate)}</td>
                  <td className="numeric">{fmtAmount(r.limit, r.currency)}</td>
                  <td>
                    <span className="ld-pill blue">{r.currency}</span>
                  </td>
                  <td className="numeric">{fmtAmount(r.utilised, r.currency)}</td>
                  <td className="numeric">{fmtAmount(r.available, r.currency)}</td>
                  <td className="numeric">{pctText(r.pct)}</td>
                  <td>
                    <span className="ld-pill blue">{r.bucket}</span>
                  </td>
                  <td>
                    <span className={"ld-pill " + pillTone[r.status]}>{r.status}</span>
                  </td>
                  <td>
                    <button className="button ld-add" onClick={() => onDrawdown(r)}>
                      <Plus size={14} />
                      Drawdown
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            {list.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={7}>Total (INR)</td>
                  <td className="numeric">{fmtAmount(t.limit)}</td>
                  <td />
                  <td className="numeric">{fmtAmount(t.used)}</td>
                  <td className="numeric">{fmtAmount(t.avail)}</td>
                  <td className="numeric">{pctText(totalPct)}</td>
                  <td colSpan={3} />
                </tr>
              </tfoot>
            )}
          </table>
          {!list.length && <div className="empty">No facilities found.</div>}
        </div>
        <footer className="ld-foot">
          <span>
            Available total: {fmtAmount(t.avail)} | Utilisation: {Math.round(totalPct)}%
          </span>
          <div className="ld-foot-right">
            <label>
              Rows
              <select aria-label="Rows" value={size} onChange={(e) => setSize(Number(e.target.value))}>
                {[10, 20, 50].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <Pager page={current} pages={pages} onPage={setPage} />
          </div>
        </footer>
      </section>
    </>
  );
}
