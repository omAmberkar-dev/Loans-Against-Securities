/*
 * Collateral & pledges: pledged securities, confirmations and releases.
 */
import React from "react";
import { Clock, Plus, ShieldCheck, TrendingUp } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { stat } from "../components/StatCard.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact } from "../utils/format.js";
export function CollateralPage() {
  const { addCollateral, colRows, cols, data, maker, setModal, total } = useWorkspace();
  return (
    <>
      <div className="stats three">
        {stat(
          "Pledged market value",
          compact(total("market")),
          "Prices are illustrative",
          ShieldCheck,
        )}
        {stat(
          "Eligible collateral value",
          compact(total("eligible")),
          "After lending margins and eligibility checks",
          TrendingUp,
          "green",
        )}
        {stat(
          "Pledges awaiting confirmation",
          data.collateral.filter((c) => c.status === "Pending").length,
          "Checker confirmation required",
          Clock,
          "amber",
        )}
      </div>
      <Panel
        title="Collateral register"
        subtitle="NSDL / CDSL pledges and registrar liens"
        action={
          maker && (
            <Button onClick={() => addCollateral()}>
              <Plus size={16} />
              Add collateral
            </Button>
          )
        }
      >
        <Table
          cols={cols}
          rows={colRows}
          name="Collateral"
          filterKey="status"
          filters={["Pending", "Pledged", "Released", "Sold"]}
          onRow={(r) => setModal({ type: "collateral", id: r.id })}
        />
      </Panel>
    </>
  );
}
