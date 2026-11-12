/* Tab 1: every facility, one row each, with a "+ Drawdown" action. Every facility's
   Facility No (SAP's facility number, the Sanction No) is a link (onFacility): to its LAS application when it has one,
   else to a read-only note of SAP's row and why LAS has no application for it, which the
   row also says under the number. The BP is plain text. */
import { alphaOut } from "../../utils/sapNumber.js";
import React, { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Table } from "../../components/Table.jsx";
import {
  bucketOf,
  fmtAmount,
  pctText,
  statusOf,
  utilisationPct,
} from "./loanRules.js";
import { date } from "../../utils/format.js";
import { NO_APPLICATION } from "../../modals/details/facility.jsx";
import { NO_FACILITY } from "../../tables/facilityNo.jsx";
import { statusText } from "../../utils/lasStatus.js";
import { CompanyCode } from "../../components/SapName.jsx";
import { applicationId } from "../../utils/display.js";

const pillTone = { "EXPIRING SOON": "amber", EXPIRED: "red", ACTIVE: "green" };
const blank = { q: "", txn: "", co: "", status: "", bucket: "" };

export function DrawdownWorkbench({ rows, onDrawdown, onFacility }) {
  const [f, setF] = useState(blank);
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
      (!f.txn ||
        r.facilityNo.toLowerCase().includes(f.txn.trim().toLowerCase())) &&
      (!f.co || r.coCode === f.co) &&
      (!f.status || r.status === f.status) &&
      (!f.bucket || r.bucket === f.bucket),
  );
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const options = (key) =>
    [...new Set(all.map((r) => r[key]))].filter(Boolean).sort();

  /* Totals are in INR: the rows are in more than one currency and there is no rate to
     convert with, so other currencies are left out of every sum. */
  const sum = (rs, k) =>
    rs.filter((r) => r.currency === "INR").reduce((s, r) => s + r[k], 0);
  const inr = (rs) => ({
    limit: sum(rs, "limit"),
    used: sum(rs, "utilised"),
    avail: sum(rs, "available"),
  });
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
        <Table
          name="Facility records"
          layoutId="facility-records"
          rows={list}
          showSearch={false}
          toolsFilters={
            <>
              <div className="search">
                <Search size={15} />
                <input
                  aria-label="Search BP or name"
                  placeholder="Search BP / Name"
                  value={f.q}
                  onChange={set("q")}
                />
              </div>
              <input
                aria-label="Facility No"
                placeholder="Facility No"
                value={f.txn}
                onChange={set("txn")}
              />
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
              <button type="button" className="button secondary small" onClick={() => setF(blank)}>
                RESET
              </button>
            </>
          }
          tableClassName="ld-table"
          initialPageSize={10}
          cols={[
            {
              key: "coCode",
              label: "Co.Code",
              render: (r) => <CompanyCode code={r.coCode} fallback="" />,
            },
            {
              key: "facilityNo",
              label: "Facility No",
              keep: true,
              render: (r) => (
                <button
                  type="button"
                  className="table-link"
                  aria-label={`Open facility ${r.facilityNo || r.id}`}
                  onClick={() => onFacility(r)}
                >
                  {alphaOut(r.facilityNo) || NO_FACILITY}
                </button>
              ),
            },
            {
              key: "applicationId",
              label: "Application ID",
              render: (r) => applicationId(r.applicationId) || NO_APPLICATION,
              export: (r) => applicationId(r.applicationId) || NO_APPLICATION,
            },
            { key: "bp", label: "BP" },
            { key: "bpName", label: "BP Name" },
            // Term Loan, Credit Line – Regular or – Tranche Based (human, 2026-11-12).
            { key: "productLabel", label: "Product Type", render: (r) => r.productLabel || "—" },
            {
              key: "startDate",
              label: "Start Date",
              render: (r) => date(r.startDate),
              export: (r) => date(r.startDate),
            },
            {
              key: "endDate",
              label: "End Date",
              render: (r) => date(r.endDate),
              export: (r) => date(r.endDate),
            },
            {
              key: "limit",
              label: "Limit Amount",
              amount: true,
              render: (r) => fmtAmount(r.limit, r.currency),
            },
            { key: "currency", label: "Curr" },
            {
              key: "utilised",
              label: "Utilised",
              amount: true,
              render: (r) => fmtAmount(r.utilised, r.currency),
            },
            {
              key: "available",
              label: "Available",
              amount: true,
              render: (r) => fmtAmount(r.available, r.currency),
            },
            {
              key: "pct",
              label: "Utilisation %",
              numeric: true,
              amount: false,
              render: (r) => pctText(r.pct),
            },
            {
              key: "bucket",
              label: "Bucket",
              render: (r) => <span className="ld-pill blue">{r.bucket}</span>,
            },
            {
              key: "status",
              label: "Status",
              render: (r) => (
                <span className={"ld-pill " + pillTone[r.status]}>
                  {statusText(r.status)}
                </span>
              ),
            },
            {
              key: "action",
              label: "Action",
              // A Term Loan with its one drawdown says why there is no other (human, 2026-11-12).
              render: (r) => (
                <button
                  className="button small ld-add"
                  onClick={() => onDrawdown(r)}
                  disabled={!!r.blocked}
                  data-tip={r.blocked || undefined}
                  aria-label={r.blocked ? `Drawdown not available: ${r.blocked}` : undefined}
                >
                  <Plus size={12} />
                  Drawdown
                </button>
              ),
            },
          ]}
        />
        <p className="panel-note">
          Available total (INR): {fmtAmount(t.avail)} | Utilisation (INR):{" "}
          {Math.round(totalPct)}%
        </p>
      </section>
    </>
  );
}
