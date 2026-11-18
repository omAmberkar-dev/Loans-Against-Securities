/* The sale record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { nf } from "../../forms/fields.js";
import { date, money } from "../../utils/format.js";
import { details, strip } from "./detailsGrid.jsx";
export function saleDetail(workspace) {
  const { checker, customerName, data, form, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const s = data.sales.find((s) => s.id === modal.id);
  title = "Securities realization";
  sub = s.id;
  body = (
    <>
      {strip([
        ["Proceeds", s.proceeds ? money(s.proceeds) : "", "lead"],
        ["Quantity", s.quantity],
        ["Settlement date", date(s.settlementDate)],
        ["Status", <Badge>{s.status}</Badge>],
      ])}
      {details(
        [
          ["Customer", customerName(s.proposalId)],
          ["Broker", s.broker],
          ["Maker", s.createdBy],
        ],
        "Sale instruction",
      )}
      <p className="muted">
        Each stage records the reference entered. No instructions are sent to
        depositories or brokers: none is connected.
      </p>
    </>
  );
  actions = checker && s.status !== "Completed" && (
    <Button
      onClick={() =>
        form(
          "Advance securities sale",
          "saleAdvance",
          [
            nf("reference", "Stage confirmation reference"),
            ...(s.step === 4
              ? [nf("amount", "Realized proceeds (₹)", { type: "number" })]
              : []),
          ],
          {},
          { id: s.id },
        )
      }
    >
      Complete current stage
    </Button>
  );
  return { title, sub, body, actions };
}
