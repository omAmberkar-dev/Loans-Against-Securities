/*
 * Customer onboarding: capture, KYC verification and operations approval.
 */
import React from "react";
import { Plus } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
export function CustomersPage() {
  const {
    cc,
    customerRows,
    data,
    kycDone,
    maker,
    newCustomer,
    setModal,
  } = useWorkspace();
  return (
    <>
      <div className="summary-strip">
        <span>
          <b>{data.customers.length}</b> Total customers
        </span>
        <span>
          <b>{data.customers.filter((c) => kycDone(c.status)).length}</b> KYC
          verified
        </span>
        <span>
          <b>
            {data.customers.filter((c) => c.status === "Verified").length}
          </b>{" "}
          Awaiting operations approval
        </span>
        <span>
          <b>
            {data.customers.filter((c) => c.status === "In review").length}
          </b>{" "}
          Awaiting review
        </span>
        <span>
          <b>{data.customers.filter((c) => c.status === "Draft").length}</b>{" "}
          Draft applications
        </span>
      </div>
      <Panel
        title="Customer directory"
        subtitle="Identity, documents and onboarding readiness"
        action={
          maker && (
            <Button onClick={newCustomer}>
              <Plus size={16} />
              New customer
            </Button>
          )
        }
      >
        <Table
          cols={cc}
          rows={customerRows}
          filters={["Draft", "In review", "Verified", "Ops approved"]}
          filterKey="status"
          name="Customers"
          onRow={(r) => setModal({ type: "customer", id: r.id })}
        />
      </Panel>
    </>
  );
}
