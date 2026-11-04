/* The invoice record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Download } from "lucide-react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { download } from "../../utils/export.js";
import { date, money } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
import { applicationId } from "../../utils/display.js";
export function invoiceDetail(workspace) {
  const { customerName, data, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const i = data.invoices.find((i) => i.id === modal.id);
  title = "Interest invoice";
  sub = i.id;
  body = (
    <>
      <Badge>{i.status}</Badge>
      {details(
        [
          ["Borrower", customerName(i.proposalId)],
          ["Invoice date", date(i.date)],
          ["Due date", date(i.due)],
        ],
        "Invoice",
      )}
      {details(
        [
          ["Amount", money(i.amount)],
          ["Balance", money(i.balance)],
        ],
        "Amounts",
      )}
    </>
  );
  actions = (
    <Button
      onClick={() =>
        download(
          i.id + ".txt",
          `LAS CENTRAL — INTEREST INVOICE\nSIMULATION\n${i.id}\nCustomer: ${customerName(i.proposalId)}\nFacility: ${applicationId(i.proposalId)}\nDate: ${date(i.date)}\nDue: ${date(i.due)}\nInterest: ${money(i.amount)}\nBalance: ${money(i.balance)}`,
        )
      }
    >
      <Download size={15} />
      Download invoice
    </Button>
  );
  return { title, sub, body, actions };
}
