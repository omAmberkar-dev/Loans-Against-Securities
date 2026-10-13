/* The collateral record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { nf, remarks } from "../../forms/fields.js";
import { date, money } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
export function collateralDetail(workspace) {
  const {
    checker,
    customerName,
    data,
    form,
    maker,
    modal,
    run,
    security,
    substitutionOptions,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const c = data.collateral.find((c) => c.id === modal.id),
    s = security(c.securityId);
  title = s.name;
  sub = c.id + " · " + customerName(c.proposalId);
  body = (
    <>
      <Badge>{c.status}</Badge>
      {details([
        ["ISIN", s.isin],
        ["Class ID", s.classId],
        ["Quantity", c.quantity],
        ["Market price", money(s.price)],
        ["Market value", money(s.price * c.quantity)],
        ["Price date", date(s.priceDate)],
        ["Depository", c.depository],
        ["Pledge reference", c.reference],
        ["Expiry", date(c.expiry)],
        ["Maker", c.createdBy],
        ...(c.otpReference ? [["Borrower OTP", c.otpReference]] : []),
        ...(c.rejectionReason ? [["Rejection remarks", c.rejectedBy ? `${c.rejectionReason} (${c.rejectedBy}${c.rejectedOn ? ", " + date(c.rejectedOn) : ""})` : c.rejectionReason]] : []),
        ...(c.substitutedFor ? [["Replaced", c.substitutedFor]] : []),
        ...(c.substitutedBy ? [["Replaced by", c.substitutedBy]] : []),
      ])}
      {c.status === "Pending" && (
        <>
          <h3>Depository pledge progress</h3>
          <ol className="pledge-flow">
            {data.pledgeStages.map((label, i) => (
              <li
                key={label}
                className={
                  i < c.pledgeStage
                    ? "done"
                    : i === c.pledgeStage
                      ? "current"
                      : ""
                }
              >
                <i aria-hidden="true" />
                <span>{label}</span>
              </li>
            ))}
            <li className={c.pledgeStage >= 3 ? "current" : ""}>
              <i aria-hidden="true" />
              <span>Cover confirmed</span>
            </li>
          </ol>
          <p className="muted">
            The depository participant approves last. Collateral carries no
            drawing power until that approval is confirmed here.
          </p>
        </>
      )}
      <div className="notice info">
        Pledge confirmation and release are recorded locally in simulation
        mode.
      </div>
    </>
  );
  actions = (
    <>
      {maker && c.status === "Pending" && c.pledgeStage < 3 && (
        <Button
          onClick={() =>
            c.pledgeStage === 1
              ? form(
                  "Record borrower OTP confirmation",
                  "pledgeAdvance",
                  [nf("reference", "Borrower OTP reference")],
                  {},
                  { id: c.id },
                )
              : run("pledgeAdvance", { id: c.id })
          }
        >
          {
            [
              "Capture borrower consent",
              "Confirm borrower OTP",
              "Send to depository participant",
            ][c.pledgeStage]
          }
        </Button>
      )}
      {checker && c.status === "Pending" && (
        <Button
          disabled={c.pledgeStage < 3}
          onClick={() => run("collateralConfirm", { id: c.id })}
        >
          Confirm pledge
        </Button>
      )}
      {checker && c.status === "Pending" && (
        <Button
          secondary
          onClick={() =>
            form(
              "Record depository rejection",
              "pledgeReject",
              [remarks("reason", "Rejection remarks")],
              {},
              { id: c.id },
            )
          }
        >
          DP rejected
        </Button>
      )}
      {maker && c.status === "Pledged" && (
        <Button
          secondary
          onClick={() =>
            form(
              "Request collateral release",
              "releaseRequest",
              [nf("reference", "Release reason")],
              {},
              { proposalId: c.proposalId, collateralId: c.id },
            )
          }
        >
          Request release
        </Button>
      )}
      {maker && c.status === "Pledged" && (
        <Button
          secondary
          disabled={!substitutionOptions(c).length}
          tip={
            substitutionOptions(c).length
              ? undefined
              : "Add a replacement pledge and take it through the depository first."
          }
          onClick={() =>
            form(
              "Substitute this holding",
              "substituteRequest",
              [
                nf("incomingId", "Replacement holding", {
                  options: substitutionOptions(c),
                }),
                nf("reference", "Substitution reason"),
              ],
              {},
              { proposalId: c.proposalId, collateralId: c.id },
            )
          }
        >
          Substitute
        </Button>
      )}
    </>
  );
  return { title, sub, body, actions };
}
