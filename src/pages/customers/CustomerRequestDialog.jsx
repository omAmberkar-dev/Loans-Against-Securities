/*
 * The customer record popup of Customer Onboarding (human, 2026-10-29: "make it look like
 * the other popups"): the shared dialog (components/Modal.jsx) with its blue header band,
 * the request's details in the shared label / value sections (modals/details/detailsGrid.jsx)
 * one under another, as an application or a drawdown shows them, the request's documents
 * (RequestDocuments: View and Download; a maker's Upload, Replace and Remove until the
 * request is approved or rejected), and the checker's actions in the shared footer. A field
 * the request does not hold keeps its label and reads "Not provided" (2026-11-26).
 */
import React, { useCallback, useEffect, useState } from "react";
import "../../styles/portalApplication.css";
import { PushbackLog as SharedPushbackLog } from "../../components/PushbackLog.jsx";
import { Pencil, RotateCcw, Undo2, XCircle } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { details, section, verbatim } from "../../modals/details/detailsGrid.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { cinApplies, udyamApplies } from "../../../server/services/vendor-request-rules.mjs";
import { getKeyIndividuals, runCommand } from "../../api/endpoints.js";
import { normalizeMobile, roleOf } from "../../../server/services/key-individuals-rules.mjs";
import { localDate } from "../../utils/format.js";
import { RequestDocuments } from "./CustomerDocuments.jsx";
import { RecordId, StatusBadge } from "./cqShared.jsx";

const maskAccount = (n = "") => (n ? `•••• •••• ${n.slice(-4)}` : "");
const stamp = (v) => {
  const d = new Date(String(v).replace(" ", "T"));
  return v && !Number.isNaN(d.getTime())
    ? localDate(d, true)
    : v || "";
};

/* [label, value, mono?] by tab and section, from the request and its form values. */
function tabs(r) {
  const v = r.values;
  return [
    {
      label: "Overview",
      sections: [
        {
          title: "Identity & Classification",
          fields: [
            ["Customer Legal Name", v.vendorLegalName, "wide"],
            ["Customer Type", v.vendorType],
            ["Legal Entity Type", v.legalEntityType],
            ["Year Established", v.yearEstablished],
            ["Relationship Manager", v.assignedRm],
          ],
        },
        { title: "Contact", fields: [["Email", v.vendorEmail], ["Contact No", r.phone]] },
      ],
    },
    {
      label: "Compliance & Banking",
      sections: [
        {
          title: "Registration & Compliance",
          fields: [
            ["PAN", v.pan, "pan"],
            ["GSTIN", v.gstin, "gstin"],
            // The MSME status decides which one the customer gives (2026-11-16): the other does not apply, so it is not listed at all.
            ...(cinApplies(v.msmeStatus) ? [["CIN", v.cin, "cin"]] : []),
            ["Registration No", v.registrationNumber, "registrationNumber"],
            ...(udyamApplies(v.msmeStatus) ? [["Udyam No", v.udyamNumber, "udyamNumber"]] : []),
            ["MSME Status", v.msmeStatus],
            ["Aadhaar No", v.aadhaar, "aadhaar"],
          ],
        },
        {
          title: "Banking Details",
          fields: [
            ["Account Holder", v.accountHolderName],
            ["Bank", v.bankName],
            ["Branch", v.branchName],
            ["Account No", maskAccount(v.accountNumber), "accountNumber"],
            ["IFSC", v.ifsc, "ifsc"],
            ["Currency", v.currency],
          ],
        },
        {
          title: "Demat Account Details",
          fields: [
            // As entered: a numeric ID keeps its leading zeros (not an SAP number to ALPHA-convert).
            ["Demat ID", verbatim(v.dematId), "dematId"],
            ["DP ID", verbatim(v.dpId), "dpId"],
            ["BO ID", verbatim(v.boId), "boId"],
            ["Depository", v.depository],
          ],
        },
      ],
    },
    {
      label: "Address & System",
      sections: [
        {
          title: "Address",
          fields: [
            ["Address", v.registeredAddress1, "wide"],
            ["City", v.registeredCity],
            ["State", v.registeredState],
            ["Postal Code", v.registeredPostalCode],
            ["Country", v.registeredCountry],
          ],
        },
        {
          title: "System & Audit",
          fields: [
            ["Customer RAQ No.", r.id],
            ["Customer Id", r.sapCustomer || (r.status === "Rejected" ? "Not created" : "Pending checker approval"), r.sapCustomer ? "sapCustomer" : undefined],
            ["SAP Status", r.sapStatus],
            ["Maker", r.createdBy],
            ["Raised", r.createdAt],
            ["Checker", r.approvedBy || r.rejectedBy || r.reversedBy],
            [r.status === "Rejected" ? "Rejected" : r.status === "Reversed" ? "Reversed" : "Approved", stamp(r.approvedAt || r.rejectedAt || r.reversedAt)],
          ],
        },
      ],
    },
  ];
}

/* The Basic Details tab in two columns, two to a row, as a portal application's (PortalApplicationDialog.jsx). */
const BASIC_ORDER = ["Identity & Classification", "Demat Account Details", "Registration & Compliance", "Banking Details", "Address", "Contact"];

/* The request's key individuals (a firm's partners, a company's directors, ...), read from SAP when the popup opens: the
   Aadhaar as SAP keeps it (masked only), each PAN with whether it was verified. */
function KeyIndividualsRecord({ request }) {
  const v = request.values || {};
  const role = v.vendorType === "Organization" ? roleOf(v.legalEntityType) : null;
  const [state, setState] = useState({ loading: true, rows: [], error: "" });
  useEffect(() => {
    if (!role) return undefined;
    let live = true;
    getKeyIndividuals(request.id).then(
      (r) => live && setState({ loading: false, rows: r?.keyIndividuals || [], error: "" }),
      (e) => live && setState({ loading: false, rows: [], error: e?.message || "The key individuals could not be read from SAP." }),
    );
    return () => {
      live = false;
    };
  }, [request.id, role?.singular]);
  if (!role) return null;
  return section(
    role.plural,
    state.loading ? (
      <p className="muted">Reading from SAP…</p>
    ) : state.error ? (
      <p className="error" role="alert">
        {state.error}
      </p>
    ) : state.rows.length ? (
      state.rows.map((p, i) =>
        details(
          [
            ["Name", p.name],
            ["PAN", `${p.pan}${p.panVerified && p.verifiedPan === p.pan ? " · verified" : " · not verified"}`],
            ["Aadhaar No", p.aadhaar],
            ["Mobile", normalizeMobile(p.mobile) || p.mobile],
            ["Address", [p.address.addressLine1, p.address.addressLine2, p.address.addressLine3, p.address.district, p.address.city, p.address.state, p.address.pinCode].filter(Boolean).join(", ")],
          ],
          `${role.singular} ${i + 1}`,
        ),
      )
    ) : (
      <p className="muted">None recorded in SAP.</p>
    ),
  );
}

/* `canChangeDocuments`: the user's role may upload, replace and remove documents (a maker). */
/* Every pushback of a customer's own request, read from SAP's return rounds (customerRequestHistory): the log. */
function PushbackLog({ id }) {
  const load = useCallback(() => runCommand("customerRequestHistory", { id }).then((r) => r.history), [id]);
  return <SharedPushbackLog load={load} />;
}

/* `isMaker`, `onForward`, `onReturnToCustomer`: the maker's step on a customer's own request (stage "maker"). */
export function CustomerRequestDialog({ request, canAct, canEdit, canChangeDocuments = false, pending, error, onApprove, onReject, onReturn, onReverse, onEdit, onClose, isMaker = false, onForward, onReturnToCustomer }) {
  const [tab, setTab] = useState("basic"); // basic | documents | history
  if (!request) return null;
  const isPending = request.status === "Pending";
  const makerStep = isPending && request.stage === "maker" && isMaker;
  const checkerStep = isPending && canAct && request.stage !== "maker";
  const sections = tabs(request).flatMap((t) => t.sections);
  const system = sections.find((x) => x.title === "System & Audit");
  return (
    <Modal
      title={request.name}
      subtitle={
        <span className="record-sub">
          Customer Record
          {/* The record's numbers, set apart from the text around them (human, 2026-10-29). */}
          <RecordId label="Customer RAQ No." value={alphaOut(request.id)} />
          {request.sapCustomer && <RecordId label="Customer Id" value={alphaOut(request.sapCustomer)} />}
          <StatusBadge value={request.status} />
        </span>
      }
      wide="preview"
      art="onboarding"
      onClose={onClose}
    >
      <div className="modal-body record-body">
        {request.stage === "customer" && (
          <div className="notice amber record-note" role="note">
            <span>
              <b>With the customer for correction.</b> It comes back to the maker once the customer resubmits on Customer Central. The
              pushbacks are under History.
            </span>
          </div>
        )}
        {request.stage === "draft" && (
          <div className="notice record-note" role="note">
            <span>The customer has not submitted this application on Customer Central yet.</span>
          </div>
        )}
        {request.status === "Returned" && !request.stage && (
          <div className="notice amber record-note" role="note">
            <span>
              <b>Returned for correction</b> by {request.returnedBy} · {stamp(request.returnedAt)}. Remarks: {request.returnRemarks || "none recorded"}
              {request.returnItems?.length > 0 && <> ({request.returnItems.join(", ")})</>}
            </span>
            {canEdit && (
              <Button small onClick={onEdit}>
                <Pencil size={14} /> Edit &amp; Reapply
              </Button>
            )}
          </div>
        )}
        {request.status === "Rejected" && (
          <div className="error record-note" role="note">
            <b>Rejected</b> by {request.rejectedBy} · {stamp(request.rejectedAt)}. Remarks: {request.rejectionReason || "none recorded"}
          </div>
        )}
        {request.status === "Reversed" && !request.sapCustomer && (
          <div className="notice amber record-note" role="note">
            <span>
              <b>Returned for correction</b> by {request.returnedBy} · {stamp(request.returnedAt)}. Remarks: {request.returnRemarks || "none recorded"}
            </span>
            {canEdit && (
              <Button small onClick={onEdit}>
                <Pencil size={14} /> Edit &amp; Reapply
              </Button>
            )}
          </div>
        )}
        {request.status === "Reversed" && request.sapCustomer && (
          <div className="notice amber record-note" role="note">
            <span>
              <b>Approval reversed</b> by {request.reversedBy} · {stamp(request.reversedAt)}.
            </span>
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="tabs sub pa-tabs" role="tablist" aria-label="Customer record sections">
          {[
            ["basic", "Basic Details"],
            ["documents", "Documents"],
            ["history", "History"],
          ].map(([key, label]) => (
            <button type="button" key={key} role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
        {tab === "basic" && (
          <>
            <div className="pa-cols">
              {BASIC_ORDER.map((title) => {
                const s = sections.find((x) => x.title === title);
                return s ? (
                  <React.Fragment key={s.title}>
                    {details(
                      s.fields.map(([label, value]) => [label, value]),
                      s.title,
                      { keepEmpty: true, gridClass: s.title === "Contact" ? "contact-grid" : "" },
                    )}
                  </React.Fragment>
                ) : null;
              })}
            </div>
            <KeyIndividualsRecord request={request} />
          </>
        )}
        {tab === "documents" && <RequestDocuments request={request} canChange={canChangeDocuments} preview />}
        {tab === "history" && (
          <>
            {details((system?.fields || []).map(([label, value]) => [label, value]))}
            {request.portalStatus && <PushbackLog id={request.id} />}
            {request.history?.length > 0 && (
              <div className="prv-table-wrap pa-history">
                <table className="prv-table" aria-label="History">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>What</th>
                    </tr>
                  </thead>
                  <tbody>
                    {request.history.map((h, i) => (
                      <tr key={i}>
                        <td>{stamp(h.at)}</td>
                        <td>{h.by || "—"}</td>
                        <td>
                          <b>{h.event}</b>
                          {h.detail && <div className="muted">{h.detail}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      {/* Close, then the role's actions in the order every screen uses (human, 2026-10-29):
          the checker's Reject, Pushback, Approve; the maker's Edit. */}
      <footer className="modal-foot record-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <span className="record-actions">
      {makerStep && (
        <>
          {onReturnToCustomer && (
            <Button warning disabled={pending} onClick={onReturnToCustomer}>
              <RotateCcw size={14} /> Pushback to Customer
            </Button>
          )}
          <Button loading={pending} onClick={onForward}>
            {pending ? "Sending…" : "Send to Checker"}
          </Button>
        </>
      )}
      {checkerStep && (
        <>
          {onReject && (
            <Button secondary danger disabled={pending} onClick={onReject}>
              <XCircle size={14} /> Reject
            </Button>
          )}
          {onReturn && (
            <Button warning disabled={pending} onClick={onReturn}>
              <RotateCcw size={14} /> Pushback
            </Button>
          )}
          <Button loading={pending} onClick={onApprove}>
            {pending ? "Approving…" : "Approve"}
          </Button>
        </>
      )}
      {request.status === "Approved" && canAct && onReverse && (
          <Button warning disabled={pending} onClick={onReverse}>
            <Undo2 size={14} /> Reverse Approval
          </Button>
      )}
      {canEdit && ["Returned", "Reversed"].includes(request.status) && !request.sapCustomer && (
        <Button onClick={onEdit}>
          <Pencil size={14} /> Edit &amp; Reapply
        </Button>
      )}
      {/* The maker's Edit of a request still waiting for the checker (2026-11-17, as a sanction's Edit):
          the whole form, filled in as saved, saved to this same request. */}
      {canEdit && isPending && !request.sapCustomer && (
        <Button secondary onClick={onEdit} tip="Change the customer's details before the checker decides">
          <Pencil size={14} /> Edit
        </Button>
      )}
        </span>
      </footer>
    </Modal>
  );
}
