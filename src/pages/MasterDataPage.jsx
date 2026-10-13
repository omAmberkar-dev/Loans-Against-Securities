import React from "react";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { SecuritiesPanel } from "./SecuritiesPanel.jsx";

/*
 * Master data: the reference tables the rest of the workspace is driven by.
 *
 * The status lists are split in two on purpose. "Workbook · Sheet4" reproduces the coded
 * status tables from the source workbook (Sheet4 A27:C36, A38:B45, D38:E45, A47:B52 and
 * D47:E53) and states, for each code, what this product actually does with it — including
 * where it does nothing. "In this product" covers the status vocabularies LAS Central
 * introduced that the workbook never coded.
 *
 * Where a value is available from the live workspace (proposal stages, the depository
 * pledge lifecycle) it is read from there rather than copied, so this page cannot drift
 * away from the code it documents.
 */

const ALIGNED = "Aligned";
const PARTIAL = "Modelled differently";
const ABSENT = "Not implemented";

/* Sheet4 A27:C36 — "Proposal Status: Pre-Disbursement". Codes match the workbook exactly. */
const PROPOSAL = [
  ["10", "Loan Application Created", ALIGNED],
  ["20", "Credit Assessment", ALIGNED],
  ["30", "Sanction", ALIGNED],
  ["31", "Fee Collection", ALIGNED],
  ["40", "KYC Checks", ALIGNED],
  ["50", "Agreement", ALIGNED],
  ["60", "Pledge Completed", ALIGNED],
  ["70", "Disbursement", ALIGNED],
];

/*
 * Sheet4 A9:F13 — "Loan Master". The workbook's own "LTV% From"/"LTV% To" columns are
 * mislabelled: they hold dates, and the end date (1999-04-01) precedes the start date
 * (2026-04-01), so they were never usable as a validity range and are not imported.
 * `SAP Prod Type` disagrees with the Customizing sheet, which is the conflict this
 * product resolves in favour of 23A while keeping Sheet4's value visible.
 */
const LOAN_MASTER = [
  ["LAS01", "Credit Line - Regular", "20A", 12],
  ["LAS02", "Credit Line - Tranche-based", "20B", 12],
  ["LAS03", "Term Loan", "20C", 12],
];

/* Sheet4 A15:F19 — "LTV Table", as a fraction in the workbook (0.5 = 50%). `key` is the
   settings field the live percentage is read from, so this table cannot go stale. */
const LTV_TABLE = [
  ["LS01", "Equity Shares", "20A", 50, "equityLtv", "Equity"],
  ["LS02", "Equity MF", "20B", 50, "equityMfLtv", "Equity MF"],
  ["LS03", "Debt MF", "20C", 90, "debtLtv", "Debt MF"],
];

/* Sheet4 A38:B45 — "LAS Loan Status". The workbook keeps loan state, margin state and
   collateral state in one coded list; this product holds them as three separate fields,
   so every concept exists but none carries the workbook's code. */
const LOAN = [
  [
    "10",
    "Disbursement Completed",
    "Loan created on approved drawdown · status Active",
    PARTIAL,
  ],
  [
    "20",
    "Regular: Loan Amt < LTV",
    "Risk status Regular · derived from the daily valuation",
    PARTIAL,
  ],
  [
    "30",
    "Margin Call: Loan Amt > LTV",
    "A margin call is opened in the margin register",
    PARTIAL,
  ],
  ["40", "Loan Repaid", "Principal cleared by receipt allocation", PARTIAL],
  ["50", "Pledge/Lien Released", "Collateral status Released", PARTIAL],
  ["60", "Loan Closed", "Loan status Closed", ALIGNED],
];

/* Sheet4 D38:E45 — "Margin Call Status". */
const MARGIN = [
  ["10", "Notification Sent to Customer", "Notice prepared", ALIGNED],
  [
    "20",
    "Repayment Done: Loan < LTV",
    "Cure by repayment · call closes as Resolved",
    PARTIAL,
  ],
  [
    "30",
    "Additional Pledge: Loan < LTV",
    "Cure by additional pledge · call closes as Resolved",
    PARTIAL,
  ],
  [
    "40",
    "Securities Sale Initiated",
    "A sale is raised against the call",
    ALIGNED,
  ],
  [
    "50",
    "Securities Sale Realization: Loan < LTV",
    "Sale completed · proceeds allocated to principal",
    ALIGNED,
  ],
];

/* Sheet4 A47:B52 — "Loan Status: Regulatory". Deliberately not implemented; see the note
   rendered beneath this table and docs/requirements.md, conflict 6. */
const REGULATORY = [
  ["10", "Regular", ABSENT],
  ["20", "SMA 1", ABSENT],
  ["30", "SMA 2", ABSENT],
  ["40", "SMA 3", ABSENT],
];

/* Sheet4 D47:E53 — "Sale of Securities Workflow", reached when the borrower takes no
   action within the cure window. The product's sale steps match one for one, in order. */
const SALE = [
  [
    "10",
    "Invocation Transfer Pledged Securities to Lenders Demat Account",
    "Invocation approval",
    ALIGNED,
  ],
  ["20", "Send Sale Order to Approved Broker", "Sale order prepared", ALIGNED],
  ["30", "Broker Note / Confirmation received", "Broker confirmation", ALIGNED],
  [
    "40",
    "Transfer Shares from Lender Demat to Broker Demat (T)",
    "Transfer recorded",
    ALIGNED,
  ],
  ["50", "Receive Funds from Broker (T+2)", "Awaiting realization", ALIGNED],
  ["60", "Receipt Allocation against Principal", "Completed", ALIGNED],
];

/* Status vocabularies this product introduced. The workbook codes none of them. */
const OWN = {
  onboarding: {
    title: "Customer onboarding status",
    subtitle:
      "The stages a customer passes before any facility can be sanctioned",
    rows: [
      ["Draft", "Captured by a maker · documents may still be added"],
      ["In review", "Submitted by the maker after a clear dedupe check"],
      [
        "Verified",
        "KYC evidence accepted by a checker · the customer code is issued here",
      ],
      [
        "Ops approved",
        "Accepted by operations · the SAP customer is created at this step",
      ],
    ],
    note: "Dedupe runs alongside these and carries its own values — Pending, Clear or Duplicate — from the local PAN and demat uniqueness check.",
  },
  collateral: {
    title: "Collateral status",
    subtitle: "What the register holds for a pledged line",
    rows: [
      [
        "Pending",
        "Raised, still working through the depository · carries no drawing power",
      ],
      [
        "Pledged",
        "Confirmed by the lender after DP approval · counts as cover",
      ],
      ["Released", "Returned to the borrower under a reviewed release"],
      ["Sold", "Realised through the controlled sale workflow"],
    ],
  },
  receipts: {
    title: "Receipts, invoices and requests",
    subtitle: "Servicing vocabularies",
    rows: [
      ["Receipt · Open", "Cash recorded, not yet appropriated"],
      [
        "Receipt · Allocated",
        "Independently allocated — interest first, then principal",
      ],
      ["Invoice · Open / Settled", "Settled once the balance reaches zero"],
      [
        "Request · Pending / Approved / Rejected",
        "Drawdowns, releases, waivers and refunds",
      ],
    ],
  },
  mandates: {
    title: "Mandates and presentations",
    subtitle: "e-NACH collection lifecycle",
    rows: [
      ["Mandate · Pending", "Registered by a maker, awaiting activation"],
      [
        "Mandate · Active",
        "Activated by a checker · eligible for presentation",
      ],
      [
        "Presentation · Presented",
        "Raised by end-of-day against a due invoice",
      ],
      [
        "Presentation · Successful",
        "Sponsor bank confirmed · books and allocates a receipt",
      ],
      [
        "Presentation · Bounced",
        "Returned · raises the configured return charge as its own invoice",
      ],
    ],
  },
};

const TREE = [
  {
    id: "securities",
    label: "Securities",
    items: [["securities", "Approved securities & valuation"]],
  },
  {
    id: "workbook",
    label: "Workbook · Sheet4",
    items: [
      ["loanMaster", "Loan master"],
      ["ltv", "LTV table"],
      ["proposal", "Proposal status · pre-disbursement"],
      ["loan", "LAS loan status"],
      ["margin", "Margin call status"],
      ["regulatory", "Loan status · regulatory"],
      ["sale", "Sale of securities workflow"],
    ],
  },
  {
    id: "own",
    label: "In this product",
    items: [
      ["onboarding", "Customer onboarding status"],
      ["collateralStatus", "Collateral status"],
      ["pledge", "Depository pledge lifecycle"],
      ["receipts", "Receipts, invoices & requests"],
      ["mandates", "Mandates & presentations"],
    ],
  },
];

/* Badge picks its colour by matching its own text, and none of these three labels would
   match, so they would all read as the same neutral blue. The alignment verdict is the
   point of this table, so it is rendered with the app's own emphasis classes instead. */
const alignmentClass = (v) =>
  v === ABSENT ? "danger-text" : v === PARTIAL ? "muted" : "";

/* Workbook tables carry a code; the product column says what LAS does with it. */
const codeCols = (hasProduct) =>
  [
    { key: "code", label: "Code" },
    { key: "workbook", label: "Workbook description", wrap: true },
    hasProduct && { key: "product", label: "In LAS Central", wrap: true },
    {
      key: "alignment",
      label: "Alignment",
      render: (r) => (
        <span className={alignmentClass(r.alignment)}>{r.alignment}</span>
      ),
    },
  ].filter(Boolean);

const rowsFrom = (list, stages) =>
  list.map((r) =>
    r.length === 3
      ? {
          id: r[0],
          code: r[0],
          workbook: r[1],
          product: stages?.[r[0]] || "—",
          alignment: r[2],
        }
      : {
          id: r[0],
          code: r[0],
          workbook: r[1],
          product: r[2],
          alignment: r[3],
        },
  );

const plainCols = [
  { key: "value", label: "Status" },
  { key: "meaning", label: "What it means", wrap: true },
];
const plainRows = (rows) =>
  rows.map(([value, meaning]) => ({ id: value, value, meaning }));

export function MasterData({ data, view, setView, securitiesScreen }) {
  const selected = TREE.flatMap((g) => g.items).some(([id]) => id === view)
    ? view
    : "securities";

  const panel = (title, subtitle, cols, rows, name, note) => (
    <Panel title={title} subtitle={subtitle}>
      <Table cols={cols} rows={rows} name={name} />
      {note && <p className="muted status-note">{note}</p>}
    </Panel>
  );

  function body() {
    switch (selected) {
      case "securities":
        return securitiesScreen();
      case "loanMaster": {
        const rows = LOAN_MASTER.map(([code, type, sheetSap, rate]) => {
          const p = (data.products || []).find((x) => x.id === code);
          return {
            id: code,
            code,
            workbook: type,
            sheetSap,
            productSap: p ? p.sap : "—",
            rate: `${rate}%`,
            liveRate: p ? `${p.rate}%` : "—",
            alignment: !p ? ABSENT : p.rate === rate ? ALIGNED : PARTIAL,
          };
        });
        return panel(
          "Loan master",
          "Workbook Sheet4 A9:F13",
          [
            { key: "code", label: "Code" },
            { key: "workbook", label: "Product type", wrap: true },
            { key: "sheetSap", label: "SAP product · Sheet4" },
            { key: "productSap", label: "SAP product · LAS Central" },
            { key: "rate", label: "Rate · Sheet4" },
            { key: "liveRate", label: "Rate · LAS Central" },
            {
              key: "alignment",
              label: "Alignment",
              render: (r) => (
                <span className={alignmentClass(r.alignment)}>
                  {r.alignment}
                </span>
              ),
            },
          ],
          rows,
          "Loan master",
          "Sheet4 gives the SAP product type as 20A/20B/20C while the Customizing sheet gives 23A/23B/23C. This product posts 23A and keeps Sheet4's value beside it, because the live SAP mapping is not yet approved. Sheet4's 'LTV% From' and 'LTV% To' columns are mislabelled — they hold dates, and the end date precedes the start date, so they are not imported as a validity range. The loan master itself is seeded and is not editable in the application.",
        );
      }
      case "ltv": {
        const rows = LTV_TABLE.map(([code, type, sap, pct, key]) => {
          const live = data.settings?.[key];
          return {
            id: code,
            code,
            workbook: type,
            sheetSap: sap,
            sheet: `${pct}%`,
            live: live === undefined ? "—" : `${live}%`,
            alignment: live === pct ? ALIGNED : PARTIAL,
          };
        });
        /* Insurance carries a lending value in this product but appears nowhere in
           Sheet4's LTV table; it comes from LAS Process B12:C16. */
        rows.push({
          id: "insurance",
          code: "—",
          workbook: "Insurance (surrender value)",
          sheetSap: "—",
          sheet: "Not in Sheet4",
          live: `${data.settings?.insuranceLtv ?? "—"}%`,
          alignment: "Added by this product",
        });
        return panel(
          "LTV table",
          "Workbook Sheet4 A15:F19 · live percentages read from the current policy settings",
          [
            { key: "code", label: "Code" },
            { key: "workbook", label: "Collateral type", wrap: true },
            { key: "sheetSap", label: "SAP product · Sheet4" },
            { key: "sheet", label: "LTV · Sheet4" },
            { key: "live", label: "LTV · LAS Central" },
            {
              key: "alignment",
              label: "Alignment",
              render: (r) => (
                <span className={alignmentClass(r.alignment)}>
                  {r.alignment}
                </span>
              ),
            },
          ],
          rows,
          "LTV table",
          "These are the initial lending values, which cap drawing. Each asset class also carries a maintenance level a configurable number of points above it, which is where a margin call begins. An administrator maintains all of these in Settings, so the LAS Central column shows what this workspace is actually running — not a copy of the workbook.",
        );
      }
      case "proposal":
        return panel(
          "Proposal status · pre-disbursement",
          "Workbook Sheet4 A27:C36 · codes as issued by the source workbook",
          codeCols(true),
          rowsFrom(PROPOSAL, data.stages),
          "Proposal status",
          `The workbook codes the pre-disbursement journey only. This product adds ${[
            80, 90, 99,
          ]
            .map((c) => `${c} ${data.stages?.[c] || ""}`.trim())
            .join(", ")} for the states a facility reaches after disbursement.`,
        );
      case "loan":
        return panel(
          "LAS loan status",
          "Workbook Sheet4 A38:B45",
          codeCols(true),
          rowsFrom(LOAN),
          "LAS loan status",
          "The workbook holds loan state, margin state and collateral state in one coded list. This product keeps them as three separate fields, so each concept exists but none carries the workbook's code.",
        );
      case "margin":
        return panel(
          "Margin call status",
          "Workbook Sheet4 D38:E45",
          codeCols(true),
          rowsFrom(MARGIN),
          "Margin call status",
          "A call here moves Open → Notice prepared → Resolved. The workbook's three cure routes — repayment, additional pledge and sale — are the ways a call reaches Resolved rather than statuses of their own.",
        );
      case "regulatory":
        return panel(
          "Loan status · regulatory",
          "Workbook Sheet4 A47:B52",
          codeCols(false),
          rowsFrom(REGULATORY.map(([c, d, a]) => [c, d, "Not implemented", a])),
          "Regulatory status",
          "Deliberately not implemented. The workbook lists SMA 1, SMA 2 and SMA 3 without approved thresholds, so this product reports numeric days past due and leaves the regulatory classification to be supplied rather than inventing one.",
        );
      case "sale":
        return panel(
          "Sale of securities workflow",
          "Workbook Sheet4 D47:E53 · reached when the borrower takes no action within the cure window",
          codeCols(true),
          rowsFrom(SALE),
          "Sale workflow",
          "The only workbook table this product implements step for step, in the same order.",
        );
      case "pledge": {
        const stages = (data.pledgeStages || []).map((s, i) => [
          `${i + 1}. ${s}`,
          i === (data.pledgeStages || []).length - 1
            ? "The pledge now sits with the borrower's depository participant; the lender cannot confirm cover until the DP approves."
            : "Carried out before the pledge reaches the depository participant.",
        ]);
        return panel(
          "Depository pledge lifecycle",
          "CDSL's published LAS flow · collateral carries no drawing power until the final confirmation",
          plainCols,
          plainRows([
            ...stages,
            [
              "Pledged",
              "Lender confirmation recorded · the line now provides cover",
            ],
            ["DP rejected", "The depository participant refused the pledge"],
          ]),
          "Pledge lifecycle",
          "Read from the live workspace, so this list cannot drift from the lifecycle the server enforces.",
        );
      }
      case "collateralStatus":
      case "onboarding":
      case "receipts":
      case "mandates": {
        const k = selected === "collateralStatus" ? "collateral" : selected;
        const o = OWN[k];
        return panel(
          o.title,
          o.subtitle,
          plainCols,
          plainRows(o.rows),
          o.title,
          o.note,
        );
      }
      default:
        return null;
    }
  }

  return (
    <div className="report-layout">
      <nav className="report-tree" aria-label="Master data">
        {TREE.map((group) => (
          <div className="report-group" key={group.id}>
            <span className="report-group-label">{group.label}</span>
            <ul>
              {group.items.map(([id, label]) => (
                <li key={id}>
                  <button
                    type="button"
                    className={selected === id ? "active" : ""}
                    aria-current={selected === id ? "true" : undefined}
                    onClick={() => setView(id)}
                  >
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="report-body" aria-live="polite">
        {body()}
      </div>
    </div>
  );
}
/* The Master data page: the tables above, with the securities master as one view. */
export function MasterDataPage() {
  const { data, tab, setTab } = useWorkspace();
  return (
    <MasterData
      data={data}
      view={tab}
      setView={setTab}
      securitiesScreen={() => <SecuritiesPanel />}
    />
  );
}
