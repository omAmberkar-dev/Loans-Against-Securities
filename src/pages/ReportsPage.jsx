import React, { useEffect, useState } from "react";
import {
  WalletCards,
  CheckCircle2,
  FileText,
  Activity,
  PanelLeftClose,
  PanelLeftOpen,
  Banknote,
  CalendarClock,
  FileCheck2,
  Layers,
  ReceiptText,
  HandCoins,
  ListChecks,
  Gauge,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { WorkbookCoverage } from "../components/WorkbookCoverage.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact, date, dateTime, num } from "../utils/format.js";
import { facilityNoCol } from "../tables/facilityNo.jsx";
import { DpdAgeingReport } from "./reports/DpdAgeingReport.jsx";
import { CollateralDashboard } from "./reports/CollateralDashboard.jsx";
import { LoanExposureDashboard } from "./reports/LoanExposureDashboard.jsx";
import { StatementOfAccount } from "./reports/StatementOfAccount.jsx";
import { applicationId } from "../utils/display.js";
import { ReportTiles } from "./reports/ReportTiles.jsx";
import { usePageHeaderOverride } from "../layout/AppShell.jsx";
import { CollateralListReport, DrawdownListReport, SanctionListReport } from "./reports/SapLists.jsx";
import { AllocationListReport, CollectionListReport, ReceiptListReport } from "./reports/CollectionLists.jsx";

const TREE = [
  {
    id: "customers",
    label: "Customer master",
    items: [["customers", "List of customers · with status"]],
  },
  {
    id: "lending",
    label: "Applications & lending",
    items: [
      ["applications", "Applications & sanctions"],
      ["loans", "Customer-wise loan portfolio"],
    ],
  },
  {
    id: "collections",
    label: "Invoices & collections",
    items: [
      ["invoices", "Customer-wise invoices · with status"],
      ["receipts", "Receipts & allocation history"],
    ],
  },
  {
    id: "collateral",
    label: "Securities & collateral",
    items: [
      ["securities", "List of approved ISINs"],
      ["collateral", "Collateral & pledge register"],
      ["ltv", "Daily LTV & shortfall report"],
    ],
  },
  {
    id: "regulatory",
    label: "Regulatory reporting",
    items: [
      ["dpd", "DPD / Ageing Report"],
      ["exchange", "Pledge reporting · to exchanges"],
      ["concentration", "Concentration by security & issuer"],
    ],
  },
  {
    id: "reconciliation",
    label: "Reconciliation & audit",
    items: [
      ["reconciliation", "Customer reconciliation"],
      ["audit", "Audit trail"],
      ["notifications", "Notification drafts"],
      ["requirements", "Requirements coverage"],
    ],
  },
];
/* The reports Reports & audit offers for now, to makers and checkers alike (human,
   2026-10-15): the DPD / Ageing Report only. The others stay defined here and on the
   server and return by being listed again; until then the page also leaves out the
   headline cards, which open them. Since 2026-11-04 this tree is what the landing's DPD Report
   tile opens (REPORTS below); the other tiles are their own screens. */
const SHOWN = new Set(["dpd"]);
const VISIBLE_TREE = TREE.map((g) => ({
  ...g,
  items: g.items.filter(([id]) => SHOWN.has(id)),
})).filter((g) => g.items.length);
const VISIBLE_IDS = VISIBLE_TREE.flatMap((g) => g.items.map(([id]) => id));
const SCREENS = { dpd: DpdAgeingReport };
/* A money column: the unit lives in the header so the rows carry digits only. */
const amount = (key, label) => ({
  key,
  label: `${label} (₹)`,
  total: true,
  render: (r) => num(r[key]),
});
const status = {
  key: "status",
  label: "Status",
  render: (r) => <Badge>{r.status}</Badge>,
};
export function Reports({
  data,
  report,
  setReport,
  customerRows,
  proposalRows,
  loanRows,
  collateralRows,
  customerColumns,
  proposalColumns,
  loanColumns,
  collateralColumns,
  open,
}) {
  /* The report list is a rail, not a page: on a wide report (the audit trail, the LTV
     report) the table wants the width more than the reader wants the menu, so the rail
     folds to a strip. The choice is the reader's and is remembered per browser; a
     storage failure (private window, blocked site data) just means it is not. */
  const [railOpen, setRailOpen] = useState(() => {
    try {
      return localStorage.getItem("las.reportRail") !== "closed";
    } catch {
      return true;
    }
  });
  const toggleRail = () => {
    setRailOpen((open) => {
      try {
        localStorage.setItem("las.reportRail", open ? "closed" : "open");
      } catch {
        /* Not remembering the choice is not a reason to refuse it. */
      }
      return !open;
    });
  };
  const selected = VISIBLE_IDS.includes(report) ? report : VISIBLE_IDS[0];
  const customerOf = (pid) =>
    data.customers.find(
      (c) => c.id === data.proposals.find((p) => p.id === pid)?.customerId,
    );
  const customerName = (pid) => customerOf(pid)?.name || pid;
  const customerCode = (pid) => customerOf(pid)?.customerCode || "—";
  const invoices = data.invoices.map((r) => ({
    ...r,
    customer: customerName(r.proposalId),
    customerCode: customerCode(r.proposalId),
    kind: r.kind || "Interest",
  }));
  const receipts = data.receipts.map((r) => ({
    ...r,
    customer: customerName(r.proposalId),
    customerCode: customerCode(r.proposalId),
    allocated: (r.allocations || []).reduce((a, x) => a + x.amount, 0),
  }));
  /* Equity only, and only pledges the depository has actually confirmed — a pledge
     still working its way through consent and DP approval is not yet held in the
     lender's favour and must not be intimated as though it were. */
  const exchangeRows = data.collateral
    .filter((c) => c.status === "Pledged")
    .map((c) => {
      const sec = data.securities.find((s) => s.id === c.securityId);
      const proposal = data.proposals.find((p) => p.id === c.proposalId);
      const cust = data.customers.find((x) => x.id === proposal?.customerId);
      return {
        ...c,
        isin: sec?.isin,
        name: sec?.name,
        type: sec?.type,
        customer: cust?.name,
        customerCode: cust?.customerCode || "—",
        pan: cust?.pan,
        facilityNo: proposal?.sanctionNo || "",
        applicationId: c.proposalId,
        value: c.quantity * (sec?.price || 0),
      };
    })
    .filter((r) => r.type === "Equity");
  const concentrationRows = [
    ...data.concentration.securities.map((r) => ({ ...r, kind: "Security" })),
    ...data.concentration.issuers.map((r) => ({ ...r, kind: "Issuer" })),
  ].map((r) => ({
    ...r,
    id: r.kind + ":" + r.key,
    status: r.share >= 25 ? "Concentrated" : "Within range",
  }));
  const ltv = data.proposals.map((p) => ({
    id: p.id,
    facilityNo: p.sanctionNo || "",
    applicationId: p.id,
    customer: customerName(p.id),
    customerCode: customerCode(p.id),
    ...data.valuations[p.id],
    status: data.valuations[p.id].shortfall > 0 ? "Collateral shortfall" : "Fully covered",
  }));
  const reconciliation = data.customers.map((c) => {
    const pids = data.proposals
      .filter((p) => p.customerId === c.id)
      .map((p) => p.id);
    const loans = data.loans.filter((l) => pids.includes(l.proposalId));
    const paid = receipts.filter(
      (r) => pids.includes(r.proposalId) && r.status === "Allocated",
    );
    return {
      id: c.id,
      name: c.name,
      customerCode: c.customerCode || "—",
      status: c.status,
      loans: loans.length,
      principal: loans.reduce((a, l) => a + l.principal, 0),
      interest: loans.reduce((a, l) => a + l.interest + l.accrued, 0),
      received: paid.reduce((a, r) => a + r.amount, 0),
      tds: paid.reduce((a, r) => a + r.tds, 0),
      unallocated: paid.reduce((a, r) => a + r.unallocated, 0),
      outstanding: loans.reduce(
        (a, l) => a + l.principal + l.interest + l.accrued,
        0,
      ),
    };
  });
  const configs = {
    customers: {
      title: "List of customers · with status",
      subtitle: "Customer identity, verification and onboarding readiness",
      cols: customerColumns,
      rows: customerRows,
      filters: ["type", "status"],
      onRow: (r) => open({ type: "customer", id: r.id }),
    },
    applications: {
      title: "Applications & sanctions",
      subtitle:
        "Requested facilities, eligible collateral and current approval stage",
      cols: proposalColumns,
      rows: proposalRows,
      filters: ["product", "status"],
      onRow: (r) => open({ type: "proposal", id: r.id }),
    },
    loans: {
      title: "Customer-wise loan portfolio",
      subtitle:
        "Principal, billed interest and accruals across all loan tranches",
      cols: loanColumns,
      rows: loanRows,
      filters: ["product", "risk"],
      onRow: (r) => open({ type: "proposal", id: r.proposalId }),
    },
    invoices: {
      title: "Customer-wise invoices · with status",
      subtitle: "Interest invoices, due dates and outstanding balances",
      cols: [
        { key: "id", label: "Invoice reference" },
        { key: "customer", label: "Customer" },
        { key: "customerCode", label: "Customer code" },
        { key: "kind", label: "Type" },
        {
          key: "date",
          label: "Invoice date",
          render: (r) => date(r.date),
          export: (r) => date(r.date),
        },
        {
          key: "due",
          label: "Due date",
          render: (r) => date(r.due),
          export: (r) => date(r.due),
        },
        amount("amount", "Invoice amount"),
        amount("balance", "Outstanding"),
        status,
      ],
      rows: invoices,
      filters: ["customer", "kind", "status"],
      onRow: (r) => open({ type: "invoice", id: r.id }),
    },
    receipts: {
      title: "Receipts & allocation history",
      subtitle:
        "Cash received, withholding and appropriation against customer dues",
      cols: [
        { key: "id", label: "Receipt reference" },
        { key: "customer", label: "Customer" },
        { key: "customerCode", label: "Customer code" },
        {
          key: "date",
          label: "Receipt date",
          render: (r) => date(r.date),
          export: (r) => date(r.date),
        },
        { key: "reference", label: "Bank reference" },
        amount("amount", "Cash received"),
        amount("tds", "TDS"),
        amount("allocated", "Allocated"),
        amount("unallocated", "Unallocated"),
        status,
      ],
      rows: receipts,
      filters: ["customer", "status"],
      onRow: (r) => open({ type: "receipt", id: r.id }),
    },
    securities: {
      title: "List of approved ISINs",
      subtitle:
        "Approved security identifiers, asset classes and valuation dates",
      cols: [
        { key: "isin", label: "ISIN" },
        { key: "name", label: "Security" },
        { key: "type", label: "Asset class" },
        { key: "classId", label: "SAP class ID" },
        { key: "issuer", label: "Issuer" },
        { key: "group", label: "SEBI group" },
        { key: "price", label: "Price / NAV (₹)", render: (r) => num(r.price) },
        {
          key: "priceDate",
          label: "Valuation date",
          render: (r) => date(r.priceDate),
          export: (r) => date(r.priceDate),
        },
      ],
      rows: data.securities.filter((s) => s.eligible),
      filters: ["type", "group", "issuer"],
    },
    collateral: {
      title: "Collateral & pledge register",
      subtitle: "Linked securities, current valuation and pledge status",
      cols: collateralColumns,
      rows: collateralRows,
      filters: ["customer", "status"],
      onRow: (r) => open({ type: "collateral", id: r.id }),
    },
    ltv: {
      title: "Daily LTV & shortfall report",
      subtitle:
        "Customer exposure against both the drawing power and the maintenance value",
      cols: [
        facilityNoCol(),
        { key: "applicationId", label: "Application ID", render: (r) => applicationId(r.applicationId), export: (r) => applicationId(r.applicationId) },
        { key: "customer", label: "Customer" },
        { key: "customerCode", label: "Customer code" },
        amount("market", "Market value"),
        amount("limit", "Drawing power"),
        amount("maintenanceEligible", "Maintenance value"),
        amount("outstanding", "Outstanding"),
        { key: "ltv", label: "Actual LTV", render: (r) => r.ltv + "%" },
        amount("drawShortfall", "Over drawing power"),
        amount("shortfall", "Margin shortfall"),
        status,
      ],
      rows: ltv,
      filters: ["customer", "status"],
      onRow: (r) => open({ type: "proposal", id: r.id }),
    },
    /*
     * RBI requires an NBFC above the asset-size threshold to tell the exchanges which
     * shares its borrowers have pledged in its favour. Only equity is listed: the
     * obligation is about shares, and mutual fund liens are not reported this way.
     */
    exchange: {
      title: "Pledge reporting · to exchanges",
      subtitle:
        "Confirmed equity pledges held in the lender's favour, for periodic exchange intimation",
      cols: [
        { key: "isin", label: "ISIN" },
        { key: "name", label: "Security" },
        { key: "customer", label: "Borrower" },
        { key: "customerCode", label: "Customer code" },
        { key: "pan", label: "PAN" },
        facilityNoCol(),
        { key: "applicationId", label: "Application ID", render: (r) => applicationId(r.applicationId), export: (r) => applicationId(r.applicationId) },
        { key: "quantity", label: "Quantity pledged" },
        amount("value", "Market value"),
        { key: "depository", label: "Depository" },
        { key: "reference", label: "Pledge reference" },
      ],
      rows: exchangeRows,
      filters: ["customer", "depository"],
    },
    concentration: {
      title: "Concentration by security & issuer",
      subtitle:
        "Pledged cover across every active facility, against the configured caps",
      cols: [
        { key: "label", label: "Name" },
        { key: "kind", label: "Level" },
        amount("value", "Pledged value"),
        { key: "facilities", label: "Facilities" },
        { key: "share", label: "Share of book", render: (r) => r.share + "%" },
        status,
      ],
      rows: concentrationRows,
      filters: ["kind", "status"],
    },
    reconciliation: {
      title: "Customer reconciliation",
      subtitle:
        "Loan balances and allocated collections by customer. Open a customer to inspect its records.",
      cols: [
        { key: "name", label: "Customer" },
        { key: "id", label: "Customer ID" },
        { key: "customerCode", label: "Customer code" },
        status,
        { key: "loans", label: "Loans" },
        amount("principal", "Principal"),
        amount("interest", "Interest & accruals"),
        amount("received", "Cash received"),
        amount("tds", "TDS"),
        amount("unallocated", "Unallocated"),
        amount("outstanding", "Outstanding"),
      ],
      rows: reconciliation,
      filters: ["status"],
      onRow: (r) => open({ type: "customer", id: r.id }),
    },
    audit: {
      title: "Audit trail",
      subtitle:
        "Server-recorded history of data changes and workflow decisions",
      cols: [
        {
          key: "at",
          label: "Timestamp",
          render: (r) => dateTime(r.at),
        },
        { key: "actor", label: "User" },
        { key: "action", label: "Action" },
        { key: "entity", label: "Reference" },
        { key: "detail", label: "Detail", wrap: true },
      ],
      rows: data.audit,
      filters: ["actor", "action"],
    },
    notifications: {
      title: "Notification drafts",
      subtitle: "Prepared locally for review; email delivery is not connected",
      cols: [
        { key: "id", label: "Draft ID" },
        { key: "recipient", label: "Recipient" },
        { key: "subject", label: "Subject" },
        { key: "entity", label: "Concerns" },
        {
          key: "createdAt",
          label: "Prepared",
          render: (r) => date(r.createdAt),
          export: (r) => date(r.createdAt),
        },
        status,
      ],
      rows: data.notifications,
      filters: ["subject", "status"],
      onRow: (r) => open({ type: "notification", id: r.id }),
    },
  };
  const active = configs[selected];
  const Screen = SCREENS[selected];
  const kpis = [
    [
      "Outstanding portfolio",
      compact(loanRows.reduce((a, l) => a + l.outstanding, 0)),
      "Principal, interest and accruals",
      WalletCards,
      "blue",
      "loans",
    ],
    [
      "Allocated cash receipts",
      compact(
        receipts
          .filter((r) => r.status === "Allocated")
          .reduce((a, r) => a + r.amount, 0),
      ),
      "Includes unapplied customer funds",
      CheckCircle2,
      "green",
      "receipts",
    ],
    [
      "Outstanding invoices",
      compact(invoices.reduce((a, r) => a + r.balance, 0)),
      "Remaining billed interest due",
      FileText,
      "amber",
      "invoices",
    ],
    [
      "Audit events shown",
      data.audit.length,
      "Persisted workspace activity",
      Activity,
      "navy",
      "audit",
    ],
  ];
  return (
    <>
      {kpis.some((k) => SHOWN.has(k[5])) && (
        <div className="stats report-stats">
          {kpis
            .filter((k) => SHOWN.has(k[5]))
            .map(([label, value, detail, Icon, tone, target]) => (
              <button
                className={"stat report-stat tone-" + tone}
                key={label}
                onClick={() => setReport(target)}
                aria-label={"Open " + configs[target].title}
              >
                <div>
                  <span>{label}</span>
                  <i className={"tone-icon " + tone}>
                    <Icon size={18} />
                  </i>
                </div>
                <strong>{value}</strong>
                <small>{detail}</small>
              </button>
            ))}
        </div>
      )}
      {/* With one report there is nothing to choose: no rail, the report takes the width. */}
      <div
        className={
          "report-layout" +
          (VISIBLE_IDS.length === 1
            ? " single"
            : railOpen
              ? ""
              : " rail-closed")
        }
      >
        {VISIBLE_IDS.length > 1 && (
          <nav className="report-tree" aria-label="Reports">
            <button
              type="button"
              className="rail-toggle"
              onClick={toggleRail}
              aria-expanded={railOpen}
              aria-label={
                railOpen ? "Hide the report list" : "Show the report list"
              }
              data-tip={
                railOpen ? "Hide the report list" : "Show the report list"
              }
            >
              {railOpen ? (
                <PanelLeftClose size={15} />
              ) : (
                <PanelLeftOpen size={15} />
              )}
              <span>Reports</span>
            </button>
            {VISIBLE_TREE.map((group) => (
              <div className="report-group" key={group.id}>
                <span className="report-group-label">{group.label}</span>
                <ul>
                  {group.items.map(([id, label]) => (
                    <li key={id}>
                      <button
                        type="button"
                        className={selected === id ? "active" : ""}
                        aria-current={selected === id ? "true" : undefined}
                        onClick={() => setReport(id)}
                      >
                        {label}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        )}
        <div className="report-body" aria-live="polite">
          {Screen ? (
            <Screen key={selected} />
          ) : active ? (
            <Panel title={active.title} subtitle={active.subtitle}>
              <Table
                key={selected}
                cols={active.cols}
                rows={active.rows}
                name={active.title}
                filterColumns={active.filters}
                onRow={active.onRow}
                exportLabel
              />
            </Panel>
          ) : (
            <Panel
              title="Product coverage"
              subtitle="Loan Against Securities product scope, by business process"
            >
              <WorkbookCoverage />
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
/*
 * The landing's tiles (human, 2026-11-04), in this order. The DPD Report is the screen above (the
 * report tree, showing the DPD / Ageing Report alone, exactly as before the tiles); the others
 * are their own screens. The id is the URL's: #reports/<id> opens that report (App.jsx route).
 */
const REPORTS = [
  { id: "dpd", title: "DPD Report", description: "Monitor overdue instalments and days past due.", icon: CalendarClock, tone: "red" },
  // Every dated entry of a facility over a period, with the balance after each (human, 2026-11-19).
  { id: "statement", title: "Statement of Account", description: "Review a facility's dues, receipts, charges and balance, entry by entry.", icon: FileText, tone: "navy", Screen: StatementOfAccount },
  { id: "collateral-list", title: "Collateral List", description: "View and track pledged collateral details.", icon: Layers, tone: "green", Screen: CollateralListReport },
  { id: "sanction-list", title: "Sanction List", description: "View approved loan sanctions and facility details.", icon: FileCheck2, tone: "blue", Screen: SanctionListReport },
  { id: "drawdown-list", title: "Drawdown List", description: "View loan disbursement transactions.", icon: Banknote, tone: "navy", Screen: DrawdownListReport },
  // The receipts and what they paid (human, 2026-11-04: reports/CollectionLists.jsx).
  { id: "receipt-list", title: "Receipt List", description: "View every receipt recorded and its approval status.", icon: ReceiptText, tone: "blue", Screen: ReceiptListReport },
  { id: "collection-list", title: "Collection List", description: "View the money collected and what is left to allocate.", icon: HandCoins, tone: "green", Screen: CollectionListReport },
  { id: "allocation-list", title: "Allocation List", description: "View which receipt paid which due, line by line.", icon: ListChecks, tone: "amber", Screen: AllocationListReport },
  // Where the book is exposed, from the figures the Overview already holds (human, 2026-11-30).
  { id: "loan-exposure", title: "Loan Exposure Dashboard", description: "See outstanding, collateral cover, LTV bands and borrower concentration at a glance.", icon: Gauge, tone: "amber", Screen: LoanExposureDashboard },
  // Pledged securities, their value, LTV and cover by facility (human, 2026-11-30).
  { id: "collateral-dashboard", title: "Collateral Dashboard", description: "Track pledged securities, collateral value and cover against exposure.", icon: ShieldCheck, tone: "green", Screen: CollateralDashboard },
  // Limit monitoring left the tiles for its own sidebar page (human, 2026-11-04: LimitMonitoringPage.jsx).
];
/* The Reports & audit page: the tiles, or the report the URL names with its breadcrumb. */
export function ReportsPage() {
  const {
    data,
    tab,
    setTab,
    customerRows,
    proposalRows,
    loanRows,
    colRows,
    cc,
    mc,
    lc,
    cols,
    setModal,
  } = useWorkspace();
  const report = REPORTS.find((r) => r.id === tab);
  /* The open report's name is the header's last crumb; the title "Reports & audit" is the way back to the tiles (one heading, not two). */
  const setHeader = usePageHeaderOverride();
  useEffect(() => {
    if (!report) return undefined;
    setHeader({
      breadcrumb: ["Workspace", report.title],
      onTitle: () => {
        setTab("");
        location.hash = "reports";
      },
    });
    return () => setHeader(null);
  }, [report?.id]);
  /* Opening a report is a step in the URL (#reports/<id>), so it can be linked to and Back
     returns to the tiles; the tab is set at once, the hash change only confirms it. */
  const openReport = (id) => {
    setTab(id || "");
    location.hash = id ? `reports/${id}` : "reports";
  };
  if (!report) return <ReportTiles reports={REPORTS} onOpen={openReport} />;
  const Screen = report.Screen;
  return (
    <>
      {Screen ? (
        <div className="report-layout single">
          <div className="report-body">
            <Screen />
          </div>
        </div>
      ) : (
        <Reports
          data={data}
          report={report.id}
          setReport={openReport}
          customerRows={customerRows}
          proposalRows={proposalRows}
          loanRows={loanRows}
          collateralRows={colRows}
          customerColumns={cc}
          proposalColumns={mc}
          loanColumns={lc}
          collateralColumns={cols}
          open={setModal}
        />
      )}
    </>
  );
}
