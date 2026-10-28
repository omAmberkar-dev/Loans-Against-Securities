import React, { useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  GitBranch,
  HandCoins,
  Info,
  LayoutGrid,
  ReceiptText,
  ShieldCheck,
  Users,
  WalletCards,
} from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact, num } from "../utils/format.js";
import "../styles/lifecycle.css";

const PHASES = [
  {
    id: "origination",
    title: "Origination",
    icon: Users,
    stages: [10, 20],
    target: "proposals",
    owner: "Maker",
    description: "Customer setup and credit assessment.",
    steps: [
      "Customer onboarding & KYC",
      "Application & collateral selection",
      "Credit assessment",
    ],
  },
  {
    id: "sanction",
    title: "Sanction & security",
    icon: ShieldCheck,
    stages: [30, 31, 40, 50, 60],
    target: "proposals",
    owner: "Maker & checker",
    description: "Limit approval, documentation and pledged cover.",
    steps: [
      "Independent sanction approval",
      "Fees, KYC & agreement",
      "Pledge confirmation",
    ],
  },
  {
    id: "disbursement",
    title: "Disbursement",
    icon: WalletCards,
    stages: [70],
    target: "loans",
    owner: "Maker & checker",
    description: "Drawing power checks and release of funds.",
    steps: [
      "Ready for disbursement",
      "Drawdown request",
      "Checker approval & SAP deal",
    ],
  },
  {
    id: "servicing",
    title: "Servicing & closure",
    icon: HandCoins,
    stages: [80, 90],
    target: "loans",
    owner: "Operations & checker",
    description: "Collections, risk monitoring and final repayment.",
    steps: [
      "Margin monitoring & invoicing",
      "Receipts, allocations & prepayment",
      "Repayment, release & closure",
    ],
  },
];

const WORKSPACES = [
  ["customers", "Customer onboarding", Users],
  ["collateral", "Collateral & pledges", ShieldCheck],
  ["collections", "Collections", ReceiptText],
  ["prepayment", "Prepayment", HandCoins],
  ["risk", "Margin & risk", Activity],
  ["reports", "Reports & audit", BarChart3],
];

export function LifecyclePage() {
  const { data, go, proposalRows, setModal, total } = useWorkspace();
  const [phase, setPhase] = useState("all");
  const selected = PHASES.find((item) => item.id === phase);
  const counts = (item) =>
    data.proposals.filter((p) => item.stages.includes(p.stage)).length;
  const rows = selected
    ? proposalRows.filter((p) => selected.stages.includes(p.stage))
    : proposalRows;
  const applicationCount = data.proposals.length;
  const applicationsLabel = (count) =>
    `${count} application${count === 1 ? "" : "s"}`;
  const cols = [
    {
      key: "sapSrNo",
      label: "Sanction Request No.",
      render: (r) => <b>{r.sapSrNo || r.id}</b>,
      export: (r) => r.sapSrNo || r.id,
    },
    { key: "name", label: "Customer" },
    { key: "sanctionNo", label: "Facility No" },
    { key: "product", label: "Product" },
    {
      key: "status",
      label: "Current stage",
      keep: true,
      render: (r) => <Badge>{r.status}</Badge>,
    },
    {
      key: "requested",
      label: "Requested (₹)",
      render: (r) => num(r.requested),
    },
    {
      key: "outstanding",
      label: "Outstanding (₹)",
      render: (r) => num(r.outstanding),
    },
  ];
  return (
    <div className="lifecycle">
      <section className="panel lifecycle-intro" aria-label="Lifecycle summary">
        <div className="surface-arches" aria-hidden="true" />
        <div className="lifecycle-intro-copy">
          <span className="lifecycle-eyebrow">
            <GitBranch size={13} /> Loan against securities
          </span>
          <h2>From application to closure</h2>
          <p>A connected view of your lending journey.</p>
        </div>
        <dl className="lifecycle-totals">
          <div>
            <dt>
              <FileCheck2 size={13} /> Applications
            </dt>
            <dd>{applicationCount}</dd>
          </div>
          <div>
            <dt>
              <WalletCards size={13} /> Active facilities
            </dt>
            <dd>{data.proposals.filter((p) => p.stage === 80).length}</dd>
          </div>
          <div>
            <dt>
              <HandCoins size={13} /> Outstanding
            </dt>
            <dd>{compact(total("outstanding"))}</dd>
          </div>
        </dl>
      </section>
      <Panel
        className="lifecycle-board"
        title="The lending journey"
        subtitle="Four connected phases. Select one to explore your applications."
        action={
          <button
            type="button"
            className={"lifecycle-all" + (phase === "all" ? " selected" : "")}
            onClick={() => setPhase("all")}
            aria-pressed={phase === "all"}
          >
            <LayoutGrid size={13} /> All applications <b>{applicationCount}</b>
          </button>
        }
      >
        <div className="lifecycle-map">
          <div
            className="lifecycle-branches"
            role="group"
            aria-label="Lifecycle phases"
          >
            {PHASES.map((item, index) => {
              const count = counts(item);
              const share = applicationCount
                ? Math.round((count / applicationCount) * 100)
                : 0;
              const active = phase === item.id;
              return (
                <article
                  key={item.id}
                  className={
                    "lifecycle-phase" +
                    (active ? " selected" : "") +
                    (count ? "" : " no-cases")
                  }
                >
                  <div className="lifecycle-node" aria-hidden="true">
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <i>
                      <ChevronRight size={13} />
                    </i>
                  </div>
                  <button
                    type="button"
                    className="lifecycle-phase-select"
                    aria-pressed={active}
                    aria-label={`${item.title}, ${applicationsLabel(count)}${active ? ", selected" : ""}`}
                    onClick={() => setPhase(active ? "all" : item.id)}
                  >
                    <span className="lifecycle-phase-top">
                      <i>
                        <item.icon size={18} />
                      </i>
                      <span
                        className={
                          "lifecycle-selection" + (active ? " on" : "")
                        }
                      >
                        {active ? (
                          <>
                            <CheckCircle2 size={12} /> Selected
                          </>
                        ) : (
                          "View phase"
                        )}
                      </span>
                    </span>
                    <h3>{item.title}</h3>
                    <p>{item.description}</p>
                    <span className="lifecycle-phase-count">
                      <b>{count}</b>
                      <span>application{count === 1 ? "" : "s"}</span>
                    </span>
                    <span
                      className="lifecycle-share"
                      aria-label={`${share}% of applications currently in ${item.title}`}
                    >
                      <span
                        className="lifecycle-share-track"
                        aria-hidden="true"
                      >
                        <i style={{ width: `${share}%` }} />
                      </span>
                      <span>{share}% of applications</span>
                    </span>
                  </button>
                  <ol
                    className="lifecycle-steps"
                    aria-label={`${item.title} activities`}
                  >
                    {item.steps.map((step) => (
                      <li key={step}>
                        <span aria-hidden="true" />
                        {step}
                      </li>
                    ))}
                  </ol>
                  <div className="lifecycle-owner">
                    <Users size={12} />
                    <span>{item.owner}</span>
                  </div>
                  <button
                    type="button"
                    className="lifecycle-open"
                    onClick={() => go(item.target)}
                  >
                    Open {item.title.toLowerCase()} <ArrowUpRight size={13} />
                  </button>
                </article>
              );
            })}
          </div>
        </div>
        <div className="lifecycle-context" role="status">
          <span className="lifecycle-context-scope">
            <span className="lifecycle-context-dot" />
            {selected ? selected.title : "All phases"}
            <ChevronRight size={12} />
            <b>{applicationsLabel(rows.length)}</b>
          </span>
          <span className="lifecycle-context-note">
            <Info size={12} />
            Counts reflect the current phase, not completion.
          </span>
        </div>
      </Panel>
      <Panel
        className="lifecycle-register"
        title={
          selected ? `${selected.title} applications` : "Application register"
        }
        subtitle={
          selected
            ? "Applications currently in this phase. Select a request to view its details."
            : "Your application book, with every case in its current phase."
        }
        action={
          selected && (
            <button
              type="button"
              className="text-button"
              onClick={() => setPhase("all")}
            >
              Clear phase filter <ArrowRight size={13} />
            </button>
          )
        }
      >
        <Table
          key={phase}
          cols={cols}
          rows={rows}
          name="Lifecycle applications"
          onRow={(r) => setModal({ type: "proposal", id: r.id })}
        />
      </Panel>
      <section
        className="panel lifecycle-workspaces"
        aria-label="Lifecycle work queues"
      >
        <div className="lifecycle-workspaces-title">
          <span>Continue working</span>
          <small>Go directly to a workspace</small>
        </div>
        <div className="lifecycle-shortcuts">
          {WORKSPACES.map(([target, label, Icon]) => (
            <button type="button" key={target} onClick={() => go(target)}>
              <Icon size={15} />
              <span>{label}</span>
              <ArrowUpRight size={12} />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
