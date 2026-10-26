/*
 * Loans & drawdowns: facilities, tranches and pending requests.
 */
import React from "react";
import { Plus } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { CheckerApprovalQueue, queueRows, useApiDrawdowns } from "./loans/CheckerApprovalQueue.jsx";
import { LoanDrawdownsMaker } from "./loans/LoanDrawdownsMaker.jsx";
export function LoansPage() {
  const {
    customerName,
    data,
    drawdown,
    lc,
    loanRows,
    maker,
    pending,
    setModal,
    tab,
    tabs,
    user,
  } = useWorkspace();
  // The checker's queue: drawdowns from the API only (CheckerApprovalQueue.jsx).
  const queue = useApiDrawdowns(data, !maker);
  // The maker's page is the Drawdown Workbench; the checker keeps the original page below.
  if (maker) return <LoanDrawdownsMaker />;
  const rows = queueRows(queue.records, data.requests, customerName, (id) => data.proposals.find((p) => p.id === id));
  /* The tabs' attention counts, from data already loaded (no extra request), refreshed with
     it after every decision or reload: the requests waiting for this checker's decision (never
     their own, as the sidebar counts them; the workspace's while SAP's list loads), and the
     loans past due (DPD above zero). */
  const mine = (r) => String(r.createdBy || "").toLowerCase() === String(user.username).toLowerCase();
  const waiting = (queue.loading ? pending : rows.filter((r) => r.status === "Pending")).filter((r) => !mine(r)).length;
  const overdue = (data.loans || []).filter((l) => Number(l.dpd) > 0).length;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return (
    <>
      {tabs([
        ["loans", "Loan portfolio", { count: overdue, label: `${plural(overdue, "loan is", "loans are")} past due` }],
        ["requests", "Approval queue", { count: waiting, label: `${plural(waiting, "request is", "requests are")} waiting for your decision` }],
      ])}
      {(tab || "loans") === "loans" ? (
        <Panel
          title="Loans & tranches"
          subtitle="Regular credit lines, tranche-based facilities and term loans"
          action={
            maker && (
              <Button onClick={() => drawdown()}>
                <Plus size={16} />
                Request drawdown
              </Button>
            )
          }
        >
          <Table
            cols={lc}
            rows={loanRows}
            name="Loans"
            onRow={(r) => setModal({ type: "proposal", id: r.proposalId })}
          />
        </Panel>
      ) : (
        <CheckerApprovalQueue queue={queue} rows={rows} setModal={setModal} />
      )}
    </>
  );
}
