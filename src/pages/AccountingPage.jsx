/*
 * SAP accounting: balanced journals, LAS's own; no SAP posting service is connected.
 */
import React from "react";
import { BarChart3, FileText, Landmark } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Panel } from "../components/Panel.jsx";
import { stat } from "../components/StatCard.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact, date, num } from "../utils/format.js";
export function AccountingPage() {
  const { data, setModal } = useWorkspace();
  return (
    <>
      <div className="notice info">
        <Landmark size={18} />
        <span>
          No SAP posting service is connected · These journals are LAS's own
          entries and are not sent to SAP.
        </span>
      </div>
      <div className="stats three">
        {stat(
          "Ready to post",
          data.journals.filter((j) => j.status === "Ready").length,
          "Awaiting accounting review",
          FileText,
        )}
        {stat(
          "Simulated postings",
          data.journals.filter((j) => j.status.startsWith("Posted")).length,
          "Stored with local reference numbers",
          Landmark,
          "green",
        )}
        {stat(
          "Journal value",
          compact(data.journals.reduce((a, j) => a + j.amount, 0)),
          "Balanced debit and credit entries",
          BarChart3,
          "navy",
        )}
      </div>
      <Panel
        title="General ledger postings"
        subtitle="Accounting entries for disbursements, interest and fees"
      >
        <Table
          cols={[
            { key: "id", label: "Journal" },
            { key: "entity", label: "Source reference" },
            { key: "debit", label: "Debit account" },
            { key: "credit", label: "Credit account" },
            {
              key: "amount",
              label: "Amount (₹)",
              render: (r) => num(r.amount),
            },
            { key: "flow", label: "Flow / condition" },
            {
              key: "date",
              label: "Entry date",
              render: (r) => date(r.date),
              export: (r) => date(r.date),
            },
            {
              key: "sapRef",
              label: "SAP reference",
              render: (r) => r.sapRef || "—",
            },
            {
              key: "status",
              label: "Posting status",
              render: (r) => <Badge>{r.status}</Badge>,
            },
          ]}
          rows={data.journals}
          name="Journals"
          onRow={(r) => setModal({ type: "journal", id: r.id })}
        />
      </Panel>
    </>
  );
}
