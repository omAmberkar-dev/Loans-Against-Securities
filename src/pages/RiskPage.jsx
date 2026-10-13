/*
 * Margin & risk monitor: shortfalls, margin calls, sales and stress tests.
 */
import React from "react";
import { AlertTriangle, Bell, Clock, RefreshCw } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { stat } from "../components/StatCard.jsx";
import { StressPanel } from "../components/StressPanel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { nf } from "../forms/fields.js";
import { compact, date, day, num } from "../utils/format.js";
import { facilityNoCol } from "../tables/facilityNo.jsx";
export function RiskPage() {
  const {
    customer,
    customerCodeOf,
    customerName,
    data,
    form,
    maker,
    openMargins,
    security,
    setModal,
    tab,
    tabs,
    total,
  } = useWorkspace();
  const rows = data.proposals
    .filter((p) => p.stage === 80)
    .map((p) => ({
      id: p.id,
      facilityNo: p.sanctionNo || "",
      facilityDesc: p.sanctionName || "",
      applicationId: p.id,
      name: customer(p.customerId)?.name,
      customerCode: customer(p.customerId)?.customerCode || "—",
      ...data.valuations[p.id],
      status: data.valuations[p.id].shortfall > 0 ? "Margin call" : "Regular",
    }));
  return (
    <>
      <div className="stats three">
        {stat(
          "Shortfall exposure",
          compact(total("shortfall")),
          "Outstanding above current drawing power",
          AlertTriangle,
          "amber",
        )}
        {stat(
          "Open margin calls",
          openMargins.length,
          "Review customer cure options",
          Bell,
        )}
        {stat(
          "Last end-of-day",
          data.runs[0]?.date || "Not run",
          "Interest accrual, DPD and limit checks",
          Clock,
          "teal",
        )}
      </div>
      {tabs([
        ["ltv", "Daily LTV monitor"],
        ["margin", "Margin calls"],
        ["stress", "Portfolio stress"],
        ["sales", "Securities sale"],
        ["eod", "End-of-day history"],
      ])}
      {(tab || "ltv") === "ltv" ? (
        <Panel
          title="Daily LTV & drawing power"
          subtitle="Stale, expired or ineligible collateral contributes zero drawing power"
          action={
            maker && (
              <Button
                onClick={() =>
                  form("Run end-of-day", "eod", [
                    nf("date", "Business date", {
                      type: "date",
                      default: day(),
                    }),
                  ])
                }
              >
                <RefreshCw size={15} />
                Run end-of-day
              </Button>
            )
          }
        >
          <Table
            cols={[
              facilityNoCol(),
              { key: "name", label: "Customer" },
              { key: "customerCode", label: "Customer code" },
              {
                key: "market",
                label: "Market value (₹)",
                render: (r) => num(r.market),
              },
              {
                key: "limit",
                label: "Drawing power (₹)",
                render: (r) => num(r.limit),
              },
              {
                key: "maintenanceEligible",
                label: "Maintenance value (₹)",
                render: (r) => num(r.maintenanceEligible),
              },
              {
                key: "outstanding",
                label: "Outstanding (₹)",
                render: (r) => num(r.outstanding),
              },
              { key: "ltv", label: "Actual LTV", render: (r) => r.ltv + "%" },
              {
                key: "drawShortfall",
                label: "Over drawing power (₹)",
                render: (r) => (
                  <span className={r.drawShortfall ? "warn-text" : ""}>
                    {num(r.drawShortfall)}
                  </span>
                ),
              },
              {
                key: "shortfall",
                label: "Margin shortfall (₹)",
                render: (r) => (
                  <b className={r.shortfall ? "danger-text" : ""}>
                    {num(r.shortfall)}
                  </b>
                ),
              },
              {
                key: "status",
                label: "Status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={rows}
            name="LTV report"
            onRow={(r) => setModal({ type: "proposal", id: r.id })}
          />
        </Panel>
      ) : tab === "margin" ? (
        <Panel
          title="Margin calls"
          subtitle="Repayment, additional collateral or controlled realization"
        >
          <Table
            cols={[
              { key: "id", label: "Margin call" },
              {
                key: "proposalId",
                label: "Customer",
                render: (r) => customerName(r.proposalId),
              },
              { key: "customerCode", label: "Customer code" },
              {
                key: "shortfall",
                label: "Shortfall (₹)",
                render: (r) => num(r.shortfall),
              },
              {
                key: "ltv",
                label: "LTV",
                render: (r) => r.ltv + "%",
              },
              {
                key: "severity",
                label: "Breach severity",
                render: (r) => (r.severity ?? "—") + "%",
              },
              {
                key: "opened",
                label: "Opened",
                render: (r) => date(r.opened),
                export: (r) => date(r.opened),
              },
              {
                key: "cureDays",
                label: "Cure window",
                render: (r) => (r.cureDays ?? "—") + " working days",
              },
              {
                key: "due",
                label: "Cure date",
                render: (r) => date(r.due),
                export: (r) => date(r.due),
              },
              {
                key: "status",
                label: "Status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.margins.map((m) => ({
              ...m,
              customerCode: customerCodeOf(m.proposalId),
            }))}
            name="Margin calls"
            onRow={(r) => setModal({ type: "margin", id: r.id })}
          />
        </Panel>
      ) : tab === "stress" ? (
        <StressPanel
          concentration={data.concentration}
          scenarios={data.scenarios}
          customerName={customerName}
          customerCodeOf={customerCodeOf}
          proposalOf={(id) => data.proposals.find((p) => p.id === id)}
          issuerOf={(id) => security(id)?.issuer || "—"}
        />
      ) : tab === "sales" ? (
        <Panel
          title="Collateral realization"
          subtitle="Invocation → sale order → broker confirmation → transfer → realization"
        >
          <Table
            cols={[
              { key: "id", label: "Sale instruction" },
              {
                key: "proposalId",
                label: "Customer",
                render: (r) => customerName(r.proposalId),
              },
              { key: "customerCode", label: "Customer code" },
              {
                key: "security",
                label: "Security",
                render: (r) => r.security || "—",
              },
              { key: "quantity", label: "Quantity" },
              { key: "broker", label: "Broker" },
              {
                key: "createdAt",
                label: "Initiated",
                render: (r) => date(r.createdAt),
                export: (r) => date(r.createdAt),
              },
              { key: "settlementDate", label: "Settlement date" },
              {
                key: "proceeds",
                label: "Realized (₹)",
                render: (r) => (r.proceeds ? num(r.proceeds) : "—"),
              },
              {
                key: "status",
                label: "Stage",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.sales.map((s) => ({
              ...s,
              customerCode: customerCodeOf(s.proposalId),
              security: security(
                data.collateral.find((c) => c.id === s.collateralId)
                  ?.securityId,
              )?.name,
            }))}
            name="Sales"
            onRow={(r) => setModal({ type: "sale", id: r.id })}
          />
        </Panel>
      ) : (
        <Panel
          title="End-of-day runs"
          subtitle="One completed run per business date; repeated accrual cannot double charge"
        >
          <Table
            cols={[
              { key: "id", label: "Run ID" },
              {
                key: "date",
                label: "Business date",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              { key: "actor", label: "Run by" },
              {
                key: "invoiced",
                label: "Invoices raised",
                render: (r) => r.invoiced ?? "—",
              },
              {
                key: "presented",
                label: "Debits presented",
                render: (r) => r.presented ?? "—",
              },
              {
                key: "noticed",
                label: "Notices drafted",
                render: (r) => r.noticed ?? "—",
              },
              { key: "exceptions", label: "Open margin calls" },
              {
                key: "status",
                label: "Status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.runs}
            name="EOD runs"
          />
        </Panel>
      )}
    </>
  );
}
