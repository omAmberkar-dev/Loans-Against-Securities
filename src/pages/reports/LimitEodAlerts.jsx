/*
 * End-of-day alerts under the Limit Monitoring Report (human, 2026-11-04): what the server's EOD
 * limit check keeps (server/integrations/limit-monitor.mjs, GET /api/limit-monitoring/eod) — the
 * last EOD days, each facility's Sanctioned Amount and Updated Max Loan Amount as captured after
 * the close, and every alert with its e-mail attempts — and, for a checker, Run EOD check (POST
 * /api/limit-monitoring/eod/run: today's check now; today's values are captured once, so running
 * again sends only what is still owed). Read only otherwise; amounts as the screen shows them.
 */
import React, { useEffect, useState } from "react";
import { BellRing, RefreshCw } from "lucide-react";
import { getLimitMonitoringEod, runLimitMonitoringEod } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Panel } from "../../components/Panel.jsx";
import { date, num } from "../../utils/format.js";
import { Skeleton } from "../../components/Skeleton.jsx";

const DAY_STATUS = { captured: "Captured", noMarket: "No market (weekend / holiday)", failed: "Failed" };
const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(/\//g, "-") : "");

export function LimitEodAlerts() {
  const [view, setView] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const load = () =>
    getLimitMonitoringEod().then(
      (v) => {
        setView(v);
        setError("");
      },
      (e) => setError(e.message),
    );
  useEffect(() => {
    load();
  }, []);
  async function run() {
    setBusy(true);
    setNotice("");
    try {
      const { run: r } = await runLimitMonitoringEod();
      setNotice(
        `EOD check ${r.runId}: ${r.captured ? `today ${DAY_STATUS[r.captured] || r.captured}` : "today's values were already captured"}; ${r.sent.length} e-mail attempt${r.sent.length === 1 ? "" : "s"}.${r.errors.length ? ` ${r.errors.join(" ")}` : ""}`,
      );
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
      load();
    }
  }
  if (error) return <p className="notice amber">The end-of-day alerts could not be loaded: {error}</p>;
  if (!view) return <Skeleton variant="table" rows={4} label="Loading the end-of-day alerts" />;
  // An answer without the check's shape (an older server): nothing to show, never a broken page.
  if (!view.config || !Array.isArray(view.days) || !Array.isArray(view.alerts)) return null;
  const c = view.config;
  // The last three EOD days with values, newest first, as columns: each facility's figures in them.
  const days = view.days.filter((d) => d.status === "captured").slice(0, 3);
  const facilities = [...new Map(days.flatMap((d) => d.facilities).map((f) => [f.facilityKey, f])).values()];
  const cell = (d, key) => d.facilities.find((f) => f.facilityKey === key);
  return (
    <Panel
      title="End-of-day alerts"
      subtitle={`Checked daily after ${c.runTimeIst} IST: an e-mail to the customer once the Sanctioned Amount is above the Updated Max Loan Amount at ${c.consecutiveDays} consecutive EOD trading days. E-mails ${c.emailsEnabled ? "on" : "off (LIMIT_MONITOR_EMAILS)"}${c.gaps?.length ? `; footer missing: ${c.gaps.join(", ")}` : ""}.`}
      action={
        view.canRun && (
          <Button small secondary onClick={run} disabled={busy} tip={`Today's EOD check now (after ${c.runTimeIst} IST). Today's values are captured once; running again sends only what is still owed.`}>
            <RefreshCw size={14} />
            {busy ? "Running…" : "Run EOD check"}
          </Button>
        )
      }
    >
      {notice && <p className="notice info" role="status">{notice}</p>}
      {view.days.length === 0 ? (
        <p className="panel-note">No end-of-day check has run yet.</p>
      ) : (
        <>
          <p className="panel-note">
            Last EOD days:{" "}
            {view.days
              .slice(0, 7)
              .map((d) => `${date(d.date)} ${DAY_STATUS[d.status] || d.status}`)
              .join(" · ")}
          </p>
          {days.length > 0 && (
            <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 6 }}>
              <table aria-label="EOD values" style={{ width: "100%" }}>
                <thead>
                  <tr>
                    <th>Facility ID</th>
                    <th>Customer</th>
                    {days.map((d) => (
                      <th key={d.date} className="numeric">
                        {date(d.date)}: Sanctioned / Updated Max Loan
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {facilities.map((f) => (
                    <tr key={f.facilityKey}>
                      <td>{f.facilityId}</td>
                      <td>{f.customerName}</td>
                      {days.map((d) => {
                        const x = cell(d, f.facilityKey);
                        const below = x?.complete && Math.round(x.sanctionAmount * 100) > Math.round(x.updatedMaxLoan * 100);
                        return (
                          <td key={d.date} className="numeric" title={x?.reason || ""}>
                            {!x ? "—" : `${num(x.sanctionAmount) || "—"} / ${num(x.updatedMaxLoan) || "—"}`}
                            {x && !x.complete ? " (incomplete)" : below ? " ▼" : ""}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <h4 style={{ margin: "20px 0 10px", padding: "0 12px", display: "flex", alignItems: "center", gap: 8 }}>
        <BellRing size={15} /> Alerts
      </h4>
      {view.alerts.length === 0 ? (
        <p className="panel-note">No facility has been below its sanctioned amount for {c.consecutiveDays} consecutive EOD days.</p>
      ) : (
        <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 6 }}>
          <table aria-label="Limit alerts" style={{ width: "100%" }}>
            <thead>
              <tr>
                <th>Facility ID</th>
                <th>Customer</th>
                <th>EOD days</th>
                <th>Raised</th>
                <th>Status</th>
                <th>Last attempt</th>
              </tr>
            </thead>
            <tbody>
              {view.alerts.map((a) => {
                const last = a.attempts[0];
                return (
                  <tr key={a.id}>
                    <td>{a.facilityId}</td>
                    <td>{a.customerName}</td>
                    <td>{a.window.map((d) => `${date(d.date)}: ${num(d.updatedMaxLoan)}`).join(" · ")}</td>
                    <td>{date(a.raisedOn)}</td>
                    <td>
                      <Badge tone={a.status === "Accepted by mail server" ? "green" : a.status === "Owed" ? "amber" : "red"}>{a.status}</Badge>
                    </td>
                    <td title={last?.reason || last?.error || ""}>
                      {last ? `${last.status} · ${at(last.at)}${last.recipient ? ` · ${last.recipient}` : ""}${last.reason || last.error ? ` · ${last.reason || last.error}` : ""}` : "Not tried yet"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
