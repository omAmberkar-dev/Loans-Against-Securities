/* The journal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { money } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
export function journalDetail(workspace) {
  const { checker, data, modal, run } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const j = data.journals.find((j) => j.id === modal.id);
  title = "Accounting journal";
  sub = j.id;
  body = (
    <>
      <Badge>{j.status}</Badge>
      {details(
        [
          ["Debit", j.debit],
          ["Credit", j.credit],
          ["Amount", money(j.amount)],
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
  actions = checker && j.status === "Ready" && (
    <Button onClick={() => run("journalPost", { id: j.id })}>
      Post in simulation
    </Button>
  );
  return { title, sub, body, actions };
}
