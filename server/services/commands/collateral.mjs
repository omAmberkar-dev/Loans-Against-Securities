/*
 * Command handlers for collateral: pledge lifecycle, confirmation and substitution.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { PLEDGE_FINAL, pledgeStages } from "../../workspace/seed.mjs";
import { marginScan } from "../margin.mjs";
import {
  check,
  date,
  find,
  id,
  number,
  own,
  text,
  today,
} from "../validation.mjs";
export const collateralCommands = {
  collateralAdd(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId),
      sec = find(s.securities, b.securityId);
    check(![90, 99].includes(p.stage), "This proposal is closed.");
    check(sec.eligible, "Security is not eligible.");
    const c = {
      id: id("COL"),
      proposalId: p.id,
      securityId: sec.id,
      quantity: number(b.quantity, 0.001),
      status: "Pending",
      // Every pledge starts at the beginning of the depository flow.
      pledgeStage: 0,
      depository:
        b.depository === "CDSL"
          ? "CDSL"
          : b.depository === "RTA"
            ? "RTA"
            : "NSDL",
      reference: text(b.reference, "Pledge reference"),
      expiry: date(b.expiry),
      createdBy: u.username,
    };
    check(c.expiry >= today(), "Collateral expiry is in the past.");
    s.collateral.unshift(c);
    entity = c.id;
    return entity;
  },
  /*
   * Walks one pledge through the depository's own steps: borrower consent, holdings
   * read back against PAN and BO ID, the pledge request, and the borrower's OTP
   * confirmation that puts it in front of their Depository Participant. The lender
   * cannot confirm cover until the DP has approved, which is the step `pledgeAdvance`
   * stops at.
   */
  pledgeAdvance(s, u, b) {
    const c = find(s.collateral, b.id);
    check(c.status === "Pending", "This pledge is no longer in progress.");
    check(
      c.pledgeStage < PLEDGE_FINAL,
      "The pledge is already with the depository participant.",
    );
    // The OTP step is the borrower's authorisation; it has to leave a reference.
    if (c.pledgeStage === 1)
      c.otpReference = text(b.reference, "Borrower OTP reference");
    c.pledgeStage++;
    c.pledgeHistory = [
      ...(c.pledgeHistory || []),
      {
        stage: pledgeStages[c.pledgeStage],
        actor: u.username,
        date: today(),
      },
    ];
  },
  pledgeReject(s, u, b) {
    const c = find(s.collateral, b.id);
    check(c.status === "Pending", "This pledge is no longer in progress.");
    c.status = "DP rejected";
    c.rejectionReason = text(b.reason || b.reference, "Rejection reason");
    c.rejectedBy = u.username;
    c.rejectedOn = today();
  },
  collateralConfirm(s, u, b) {
    const c = find(s.collateral, b.id);
    own(u, c);
    check(c.status === "Pending", "Pledge has already been processed.");
    check(
      c.pledgeStage >= PLEDGE_FINAL,
      "Complete the depository pledge steps before confirming cover.",
    );
    c.status = "Pledged";
    c.confirmedBy = u.username;
    marginScan(s);
  },
  /*
   * Swapping one pledged holding for another, as a single decision.
   *
   * Both legs are named up front and settle together, so the checker sees what is
   * replacing what, and the post-swap position is validated before either leg moves.
   * Releasing first and pledging afterwards would expose the facility in between;
   * pledging first and releasing afterwards hides the intent from the approver and
   * leaves the release to be argued on its own merits later. The incoming leg has to
   * have cleared the depository already — the lender can commit its own confirmation
   * to the same transaction, but it cannot commit the DP's.
   */
  substituteRequest(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(p.stage === 80, "Substitution is available for active facilities.");
    const out = find(s.collateral, b.collateralId);
    const incoming = find(s.collateral, b.incomingId);
    check(
      out.proposalId === p.id && incoming.proposalId === p.id,
      "Both holdings must belong to this facility.",
    );
    check(out.id !== incoming.id, "Choose two different holdings.");
    check(out.status === "Pledged", "The outgoing holding is not pledged.");
    check(
      incoming.status === "Pending" && incoming.pledgeStage >= PLEDGE_FINAL,
      "The incoming pledge must be approved by the depository participant first.",
    );
    const r = {
      id: id("REQ"),
      type: "Substitution",
      proposalId: p.id,
      amount: 0,
      collateralId: out.id,
      incomingId: incoming.id,
      status: "Pending",
      createdAt: today(),
      createdBy: u.username,
      reference: text(b.reference, "Substitution reason"),
    };
    s.requests.unshift(r);
    entity = r.id;
    return entity;
  },
};
