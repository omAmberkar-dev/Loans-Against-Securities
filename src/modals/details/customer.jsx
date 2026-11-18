/* The customer record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { date } from "../../utils/format.js";
import { nf, remarks } from "../../forms/fields.js";
import { details, section, strip } from "./detailsGrid.jsx";
export function customerDetail(workspace) {
  const {
    act,
    checker,
    customer,
    form,
    maker,
    modal,
    newProposal,
    operations,
    run,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const c = customer(modal.id);
  title = c.name;
  sub = c.id + " · Customer onboarding";
  body = (
    <>
      {strip([
        ["Customer code", c.customerCode, "lead"],
        ["SAP business partner", c.sapCustomer],
        ["Customer type", c.type],
        ["Status", <Badge>{c.status}</Badge>],
        ["Dedupe", c.dedupe && <Badge>{c.dedupe}</Badge>],
      ])}
      {details(
        [
          ["PAN", c.pan],
          ["GST / TAN / LEI", [c.gst, c.tan, c.lei].filter(Boolean).join(" / ")],
        ],
        "Identity",
      )}
      {details(
        [
          ["Email", c.email],
          ["Mobile", c.phone],
          ["Address", c.address],
          ["City / State / Pincode", [c.city, c.state, c.pincode].filter(Boolean).join(" / ")],
        ],
        "Contact",
      )}
      {details(
        [
          ["Demat bank", c.dematBank],
          ["Depository", c.depository],
          ["DP ID", c.dpId],
          ["Demat account", c.dematId],
          // A record without a BO ID or depository (customerCreate takes neither) leaves them out.
          ["BO ID", c.boId],
        ],
        "Demat Account Details",
      )}
      {details(
        [
          ["Verified by", c.verifiedBy],
          ["Operations approval", c.opsApprovedBy],
          // Operations' remarks when it last sent the customer back to the maker.
          [
            "Operations rejection remarks",
            c.opsRejectionReason &&
              `${c.opsRejectionReason} (${c.opsRejectedBy}${c.opsRejectedOn ? ", " + date(c.opsRejectedOn) : ""})`,
          ],
        ],
        "Approvals",
      )}
      {section(
        "Documents",
        <>
          {/* LAS keeps no data of its own, and SAP has no document service yet. */}
          <p className="muted">No documents: SAP has no document service connected yet.</p>
        </>,
      )}
    </>
  );
  actions = (
    <>
      {maker && c.status === "Draft" && (
        <>
          <Button
            secondary
            onClick={() => run("customerDedupe", { id: c.id })}
          >
            Run local dedupe
          </Button>
          <Button onClick={() => run("customerSubmit", { id: c.id })}>
            Submit for review
          </Button>
        </>
      )}
      {checker && c.status === "In review" && (
        <Button onClick={() => run("customerApprove", { id: c.id })}>
          Approve customer
        </Button>
      )}
      {/* The operations gate. In live mode approving here creates the customer in
          SAP, which cannot be undone, so it is offered only on a verified customer
          and only to operations (or admin), exactly as the server permits it. */}
      {operations && c.status === "Verified" && (
        <>
          <Button
            secondary
            onClick={() =>
              form(
                "Reject customer",
                "customerOpsReject",
                [remarks("reason", "Rejection remarks")],
                {},
                { id: c.id },
              )
            }
          >
            Reject for operations
          </Button>
          <Button onClick={() => run("customerOpsApprove", { id: c.id })}>
            Approve for operations
          </Button>
        </>
      )}
      {maker && (
        <Button secondary onClick={newProposal}>
          New application
        </Button>
      )}
    </>
  );
  return { title, sub, body, actions };
}
