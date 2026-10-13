/* The customer record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Download, FileText } from "lucide-react";
import { documentUrl } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { date } from "../../utils/format.js";
import { DocumentUpload } from "../../forms/DocumentUploadForm.jsx";
import { nf, remarks } from "../../forms/fields.js";
import { details, section } from "./detailsGrid.jsx";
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
      <div className="detail-heading">
        <Badge>{c.status}</Badge>
        <Badge>{c.dedupe}</Badge>
      </div>
      {details(
        [
          ["Customer code", c.customerCode],
          ["SAP business partner", c.sapCustomer],
          ["Customer type", c.type],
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
          ["DP ID", c.dpId],
          ["Demat account", c.dematId],
        ],
        "Demat account",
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
          <div className="document-list">
            {c.documents.map((d) => (
              <a key={d.id} href={documentUrl(d.id)}>
                <FileText size={18} />
                <span>
                  {d.type}
                  <small>{d.name}</small>
                </span>
                <Download size={16} />
              </a>
            ))}
            {!c.documents.length && (
              <p className="muted">
                No documents uploaded. Seeded verified customers are
                illustrative records.
              </p>
            )}
          </div>
          {maker && ["Draft", "In review"].includes(c.status) && (
            <DocumentUpload
              customerId={c.id}
              onSave={(v) => act("documentAdd", v, false)}
            />
          )}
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
