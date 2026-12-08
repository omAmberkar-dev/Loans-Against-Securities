/*
 * The pushback log of one record, as every review dialog shows it: each round from SAP's return tables, oldest first, with
 * who sent it where, when, the remark and whether it was answered. Either give `type` + `id` (read through
 * /api/pushback-history) or `load`, a function that returns the rounds (customer onboarding reads its own).
 */
import React, { useEffect, useState } from "react";
import { getPushbackHistory } from "../api/endpoints.js";
import { localDate } from "../utils/format.js";

const stamp = (v) => {
  const d = new Date(String(v).replace(" ", "T"));
  return v && !Number.isNaN(d.getTime()) ? localDate(d, true) : v || "";
};
const ROLE = { maker: "Maker", checker: "Checker", customer: "Customer" };

export function PushbackLog({ type, id, load }) {
  const [log, setLog] = useState(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let live = true;
    setLog(null);
    setFailed("");
    (load ? load() : getPushbackHistory(type, id).then((r) => r.rounds))
      .then((rounds) => live && setLog(rounds || []))
      .catch((e) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [type, id, load]);
  if (failed) return <p className="error" role="alert">The pushbacks could not be read from SAP: {failed}</p>;
  if (!log) return <p className="muted">Reading the pushbacks from SAP…</p>;
  if (!log.length) return <p className="muted">No pushbacks on this record.</p>;
  return (
    <div className="prv-table-wrap pa-history">
      <table className="prv-table" aria-label="Pushbacks">
        <thead>
          <tr>
            <th>Pushback</th>
            <th>When</th>
            <th>From → to</th>
            <th>By</th>
            <th>Remarks</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {log.map((p) => (
            <tr key={p.round}>
              <td>{p.round}</td>
              <td>{stamp(p.at)}</td>
              <td>
                {ROLE[p.from] || p.from} → {ROLE[p.to] || p.to}
              </td>
              <td>{p.by || "—"}</td>
              <td>{p.remark || "—"}</td>
              <td>{p.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
