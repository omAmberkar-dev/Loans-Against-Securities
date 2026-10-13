/* The security record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import { date, money } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
export function securityDetail(workspace) {
  const { modal, security } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const s = security(modal.id);
  title = s.name;
  sub = s.isin;
  body = details(
    [
      ["Class ID", s.classId],
      ["Type", s.type],
      ["Price", money(s.price)],
      ["Price date", date(s.priceDate)],
      ["Eligibility", s.eligible ? "Approved" : "Inactive"],
    ],
    "Security",
  );
  return { title, sub, body, actions };
}
