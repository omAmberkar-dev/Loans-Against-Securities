import React, { useEffect, useRef, useState } from "react";
import {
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
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact, num } from "../utils/format.js";
import "../styles/lifecycle.css";

/* `amount` is the figure a phase is measured by (human, 2026-10-29): what was asked for
   until the sanction, the sanctioned limit while it waits to be drawn, then what is owed. */
const PHASES = [
  {
    id: "origination",
    title: "Origination",
    icon: Users,
    stages: [10, 20],
    target: "proposals",
    owner: "Maker",
    description: "Customer setup and credit assessment.",
    amount: ["requested", (p) => p.requested],
  },
  {
    id: "sanction",
    title: "Sanction & security",
    icon: ShieldCheck,
    stages: [30, 31, 40, 50, 60],
    target: "proposals",
    owner: "Maker & checker",
    description: "Limit approval, documentation and pledged cover.",
    amount: ["requested", (p) => p.requested],
  },
  {
    id: "disbursement",
    title: "Disbursement",
    icon: WalletCards,
    stages: [70],
    target: "loans",
    owner: "Maker & checker",
    description: "Drawing power checks and release of funds.",
    amount: ["sanctioned", (p) => p.sanction ?? p.requested],
  },
  {
    id: "servicing",
    title: "Servicing & closure",
    icon: HandCoins,
    stages: [80, 85, 90],
    target: "loans",
    owner: "Operations & checker",
    description: "Collections, risk monitoring and final repayment.",
    amount: ["outstanding", (p) => p.outstanding],
  },
];

const WORKSPACES = [
  ["customers", "Customer onboarding", Users],
  ["pledging", "Collateral pledging", ShieldCheck],
  ["collections", "Collections", ReceiptText],
  ["prepayment", "Prepayment", HandCoins],
  ["reports", "Reports & audit", BarChart3],
];

const phaseOf = (p) =>
  PHASES.findIndex((item) => item.stages.includes(p.stage));
const sum = (rows, fn) => rows.reduce((a, r) => a + (Number(fn(r)) || 0), 0);

/*
 * What a record waits on next, and whose move it is (human, 2026-10-29). Mirrors the
 * actions the application's detail offers each role (modals/details/proposal.jsx): the
 * checker decides a pending application (stages 10–30) and a pending request on a
 * facility; the maker corrects a returned application, completes the post-sanction steps
 * (31–60) and raises the drawdown on a facility ready for disbursement.
 */
function nextStep(p, request, stages) {
  if (p.stage === 99) return { text: "Rejected", who: "" };
  if (p.returned) return { text: "Correct and resubmit", who: "maker" };
  if ([10, 20, 30].includes(p.stage))
    return { text: "Sanction decision", who: "checker" };
  if (p.stage >= 31 && p.stage < 70)
    return {
      text: `Complete ${String(stages[p.stage] || "stage").toLowerCase()}`,
      who: "maker",
    };
  if (request) return { text: `${request.type} approval`, who: "checker" };
  if (p.stage === 70) return { text: "Request drawdown", who: "maker" };
  if (p.stage === 80) return { text: "Servicing", who: "" };
  // A closure under way (utils/closure.js CLOSING_STAGE): its steps run on their own after the checker's approval.
  if (p.stage === 85) return { text: "Loan Closure in Progress", who: "" };
  if (p.stage === 90) return { text: "Closed", who: "" };
  return { text: stages[p.stage] || "—", who: "" };
}

/* Figures count up to their value, and from the old value to a new one, so a filter or a
   fresh snapshot reads as a change rather than a jump (human, 2026-10-29). Not for anyone
   who asks for reduced motion, nor where there are no animation frames. */
const stillMotion = () =>
  typeof window === "undefined" ||
  typeof window.requestAnimationFrame !== "function" ||
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

function useCountUp(target, duration = 650) {
  const value = Number(target) || 0;
  const [shown, setShown] = useState(() => (stillMotion() ? value : 0));
  const from = useRef(shown);
  useEffect(() => {
    if (stillMotion() || from.current === value) {
      from.current = value;
      setShown(value);
      return undefined;
    }
    const start = from.current;
    let frame = 0,
      began = null;
    const tick = (now) => {
      began ??= now;
      const t = Math.min(1, (now - began) / duration);
      const v = t === 1 ? value : start + (value - start) * (1 - (1 - t) ** 3);
      from.current = v;
      setShown(v);
      if (t < 1) frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [value, duration]);
  return shown;
}
function CountUp({ value, format = (n) => Math.round(n) }) {
  const shown = useCountUp(value);
  // A zero figure reads blank (utils/format.js figure).
  return <>{value ? format(shown) : ""}</>;
}

/* A record's place in the journey: four segments, one per phase, filled up to where it
   stands; the current one part-filled by how far through that phase's stages it is. */
function Progress({ p }) {
  const at = phaseOf(p);
  const rejected = p.stage === 99;
  const fill = (i) => {
    if (rejected || at < 0 || i > at) return 0;
    if (i < at || p.stage === 90) return 100;
    const { stages } = PHASES[at];
    return Math.round(
      ((stages.indexOf(p.stage) + 1) / (stages.length + 1)) * 100,
    );
  };
  const label = rejected
    ? "Rejected, left the journey"
    : at < 0
      ? "Not in a lifecycle phase"
      : `Phase ${at + 1} of ${PHASES.length}: ${PHASES[at].title}`;
  return (
    <span
      className={
        "lifecycle-progress" +
        (rejected ? " rejected" : "") +
        (p.returned ? " returned" : "")
      }
      role="img"
      aria-label={label}
      data-tip={label}
    >
      {PHASES.map((item, i) => (
        <i key={item.id} className={i === at ? "current" : undefined}>
          <b style={{ width: `${fill(i)}%` }} />
        </i>
      ))}
      <span aria-hidden="true">
        {rejected ? "—" : at < 0 ? "" : `${at + 1}/${PHASES.length}`}
      </span>
    </span>
  );
}

export function LifecyclePage() {
  const {
    checker,
    data,
    go,
    maker,
    openMargins = [],
    pending = [],
    proposalRows,
    setModal,
    total,
  } = useWorkspace();
  const [phase, setPhase] = useState("all");
  const [stage, setStage] = useState("");
  const [view, setView] = useState("all");
  const selected = PHASES.find((item) => item.id === phase);
  const stages = data.stages || {};

  const requestOf = (p) => pending.find((r) => r.proposalId === p.id);
  const stepOf = (p) => nextStep(p, requestOf(p), stages);
  /* Waiting on the signed-in role: an admin is maker and checker both, an auditor neither. */
  const mine = (p) => {
    const { who } = stepOf(p);
    return (
      (who === "maker" && maker) ||
      (who === "checker" && checker) ||
      (checker && !!requestOf(p))
    );
  };
  const actor = maker || checker;

  /* A phase's live stages from the workspace's own stage names, plus the returned ones
     (still at their stage, but the maker's again) when there are any: together they add
     up to the phase's count. */
  const stepsOf = (item) =>
    [
      ...item.stages.map((s) => ({
        key: String(s),
        label: stages[s] || `Stage ${s}`,
        test: (p) => p.stage === s && !p.returned,
      })),
      {
        key: "returned",
        label: "Returned to maker",
        test: (p) => p.returned && item.stages.includes(p.stage),
        optional: true,
      },
    ]
      .map((s) => ({ ...s, count: proposalRows.filter(s.test).length }))
      .filter((s) => !s.optional || s.count);

  /* Work that is not an application row but belongs to a phase: a link to its queue. */
  const queuesOf = (item) =>
    ({
      disbursement: [
        [
          "Drawdown requests pending",
          pending.filter((r) => r.type === "Drawdown").length,
          "loans",
        ],
      ],
      servicing: [["Open margin calls", openMargins.length, "limits"]],
    })[item.id] || [];

  const step =
    selected && stage ? stepsOf(selected).find((s) => s.key === stage) : null;
  const scoped = proposalRows.filter(
    (p) =>
      (!selected || selected.stages.includes(p.stage)) &&
      (!step || step.test(p)),
  );
  const waiting = scoped.filter(mine);
  const rows = actor && view === "attention" ? waiting : scoped;
  const mineTotal = actor ? proposalRows.filter(mine).length : 0;
  const applicationCount = data.proposals.length;
  const applicationsLabel = (count) =>
    `${count} application${count === 1 ? "" : "s"}`;

  const choosePhase = (id) => {
    setPhase(id);
    setStage("");
  };
  const chooseStage = (item, key) => {
    setPhase(item.id);
    setStage(phase === item.id && stage === key ? "" : key);
  };
  const showMine = () => {
    choosePhase("all");
    setView("attention");
    document
      .querySelector(".lifecycle-register")
      ?.scrollIntoView?.({
        behavior: stillMotion() ? "auto" : "smooth",
        block: "start",
      });
  };

  const cols = [
    {
      key: "sapSrNo",
      label: "Request Id",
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
      key: "progress",
      label: "Progress",
      render: (r) => <Progress p={r} />,
      export: (r) =>
        r.stage === 99 ? "Rejected" : PHASES[phaseOf(r)]?.title || "",
      sortValue: (r) => (r.stage === 99 ? -1 : r.stage),
    },
    {
      key: "nextStep",
      label: "Next step",
      render: (r) => {
        const { text, who } = stepOf(r);
        const yours = actor && mine(r);
        return (
          <span className={"lifecycle-next" + (yours ? " yours" : "")}>
            {yours && (
              <span className="lifecycle-attn-dot still" aria-hidden="true" />
            )}
            <span>
              {text}
              {who && <em> · {yours ? "you" : who}</em>}
            </span>
          </span>
        );
      },
      export: (r) => {
        const { text, who } = stepOf(r);
        return who ? `${text} (${who})` : text;
      },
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
    {
      key: "action",
      label: "Action",
      render: (r) => {
        const request = requestOf(r);
        return (
          <span className="lifecycle-row-actions">
            <Button
              small
              secondary={!(actor && mine(r))}
              onClick={() => setModal({ type: "proposal", id: r.id })}
            >
              {actor && mine(r) ? "Review" : "View"}
            </Button>
            {request && (
              <Button
                small
                secondary
                onClick={() => setModal({ type: "request", id: request.id })}
              >
                {request.type}
              </Button>
            )}
          </span>
        );
      },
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
        <dl className={"lifecycle-totals" + (actor ? " with-attention" : "")}>
          <div>
            <dt>
              <FileCheck2 size={13} /> Applications
            </dt>
            <dd>
              <CountUp value={applicationCount} />
            </dd>
          </div>
          <div>
            <dt>
              <WalletCards size={13} /> Active facilities
            </dt>
            <dd>
              <CountUp
                value={data.proposals.filter((p) => p.stage === 80).length}
              />
            </dd>
          </div>
          <div>
            <dt>
              <HandCoins size={13} /> Outstanding
            </dt>
            <dd>
              <CountUp value={total("outstanding")} format={compact} />
            </dd>
          </div>
          {/* Maker and checker only: what is theirs to move, one click from the list of it. */}
          {actor && (
            <div
              className={"lifecycle-total-attention" + (mineTotal ? " on" : "")}
            >
              <dt>
                <span className="lifecycle-attn-dot" aria-hidden="true" />{" "}
                Waiting on you
              </dt>
              <dd>
                <button
                  type="button"
                  className="text-button"
                  onClick={showMine}
                  disabled={!mineTotal}
                  aria-label={`${mineTotal} application${mineTotal === 1 ? "" : "s"} waiting on you; show them`}
                >
                  <CountUp value={mineTotal} />
                  {mineTotal > 0 && <ArrowRight size={13} />}
                </button>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <Panel
        className="lifecycle-board"
        title="The lending journey"
        subtitle="Four connected phases. Select a phase or one of its stages to filter the register."
        action={
          <button
            type="button"
            className={"lifecycle-all" + (phase === "all" ? " selected" : "")}
            onClick={() => choosePhase("all")}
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
              const inPhase = proposalRows.filter((p) =>
                item.stages.includes(p.stage),
              );
              const count = inPhase.length;
              const share = applicationCount
                ? Math.round((count / applicationCount) * 100)
                : 0;
              const yours = actor ? inPhase.filter(mine).length : 0;
              const [amountLabel, amountOf] = item.amount;
              const active = phase === item.id;
              return (
                <article
                  key={item.id}
                  style={{ "--phase": index }}
                  className={
                    "lifecycle-phase" +
                    (active ? " selected" : "") +
                    (count ? " flowing" : " no-cases") +
                    (yours ? " has-attention" : "")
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
                    aria-label={`${item.title}, ${applicationsLabel(count)}${yours ? `, ${yours} waiting on you` : ""}${active ? ", selected" : ""}`}
                    onClick={() => choosePhase(active ? "all" : item.id)}
                  >
                    <span className="lifecycle-phase-top">
                      <i>
                        <item.icon size={18} />
                      </i>
                      {yours > 0 && (
                        <span className="lifecycle-phase-attention">
                          <span className="lifecycle-attn-dot" /> {yours}{" "}
                          waiting on you
                        </span>
                      )}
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
                      <b>
                        <CountUp value={count} />
                      </b>
                      <span>application{count === 1 ? "" : "s"}</span>
                    </span>
                    <span className="lifecycle-phase-amount">
                      <CountUp
                        value={sum(inPhase, amountOf)}
                        format={compact}
                      />{" "}
                      {amountLabel}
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
                  <ul
                    className="lifecycle-steps"
                    aria-label={`${item.title} stages`}
                  >
                    {stepsOf(item).map((s) => {
                      const on = active && stage === s.key;
                      return (
                        <li key={s.key}>
                          <button
                            type="button"
                            className={
                              "lifecycle-stage" +
                              (on ? " selected" : "") +
                              (s.count ? "" : " empty") +
                              (s.key === "returned" ? " returned" : "")
                            }
                            aria-pressed={on}
                            aria-label={`${s.label}: ${applicationsLabel(s.count)}${on ? ", selected" : ""}`}
                            onClick={() => chooseStage(item, s.key)}
                          >
                            <span
                              className="lifecycle-stage-dot"
                              aria-hidden="true"
                            />
                            <span className="lifecycle-stage-name">
                              {s.label}
                            </span>
                            <b>{s.count}</b>
                          </button>
                        </li>
                      );
                    })}
                    {queuesOf(item).map(([label, n, target], i) => (
                      <li
                        key={label}
                        className={
                          i === 0 ? "lifecycle-queue-start" : undefined
                        }
                      >
                        <button
                          type="button"
                          className={
                            "lifecycle-stage queue" + (n ? "" : " empty")
                          }
                          onClick={() => go(target)}
                          aria-label={`${label}: ${n}. Open the queue.`}
                        >
                          <ArrowUpRight size={11} aria-hidden="true" />
                          <span className="lifecycle-stage-name">{label}</span>
                          <b>{n}</b>
                        </button>
                      </li>
                    ))}
                  </ul>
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
            {step && (
              <>
                <ChevronRight size={12} />
                {step.label}
              </>
            )}
            <ChevronRight size={12} />
            <b>{applicationsLabel(scoped.length)}</b>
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
          step
            ? `${step.label} applications`
            : selected
              ? `${selected.title} applications`
              : "Application register"
        }
        subtitle={
          selected
            ? "Applications currently in this phase. Select a request to view its details."
            : "Your application book, with every case in its current phase and its next step."
        }
        action={
          selected && (
            <button
              type="button"
              className="text-button"
              onClick={() => choosePhase("all")}
            >
              Clear phase filter <ArrowRight size={13} />
            </button>
          )
        }
      >
        {/* Maker and checker: the register, or just what waits on them (human, 2026-10-29). */}
        {actor && (
          <Tabs
            sub
            active={view}
            onSelect={setView}
            items={[
              ["all", `All in view (${scoped.length})`],
              [
                "attention",
                "Waiting on you",
                {
                  count: waiting.length,
                  label: `${waiting.length} waiting on you`,
                },
              ],
            ]}
          />
        )}
        <Table
          key={`${phase}:${stage}:${view}`}
          cols={cols}
          rows={rows}
          name="Lifecycle applications"
          emptyMessage={
            view === "attention" && actor
              ? "Nothing here is waiting on you."
              : undefined
          }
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
