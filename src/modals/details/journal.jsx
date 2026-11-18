/* The journal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { money } from "../../utils/format.js";
import { details, strip } from "./detailsGrid.jsx";
export function journalDetail(workspace) {
  const { data, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const j = data.journals.find((j) => j.id === modal.id);
  title = "Accounting journal";
  sub = j.id;
  body = (
    <>
      {strip([
        ["Amount", money(j.amount), "lead"],
        ["Debit", j.debit],
        ["Credit", j.credit],
        ["Status", <Badge>{j.status}</Badge>],
      ])}
      {details(
        [
          ["Flow / condition", j.flow],
        ],
        "Entry",
      )}
      {details(
        [
          ["Source", j.entity],
          ["SAP reference", j.sapRef],
        ],
        "References",
      )}
    </>
  );
  // No SAP posting service is connected, so a journal has no action.
  return { title, sub, body, actions };
}
