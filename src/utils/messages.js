/*
 * What the screen says after an action (human, 2026-10-26: no bare "Success" / "Failed").
 * The server's own message wins whenever it sends one (it names the SAP number created,
 * the email sent…); these are the outcomes for the actions that answer without one, each
 * saying what happened and, where it matters, what comes next. Never shown for a failure:
 * act() (App.jsx) only reaches them once the server has answered 2xx.
 */
const DONE = {
  proposalCreate: "Loan application saved in SAP.",
  proposalAdvance: "Application moved to its next stage.",
  proposalResubmit: "Application resubmitted. It is back in the checker's approval queue.",
  proposalReject: "Application rejected. Your remark is saved with it, and the maker can see it.",
  proposalReverse: "Application returned to the maker for correction, with your remark.",
  proposalDelete: "Application deleted from SAP.",
  drawdownRequest: "Drawdown request created and sent to the checker for approval.",
  drawdownResubmit: "Drawdown request corrected and resubmitted for the checker's approval.",
  drawdownEdit: "Drawdown request updated. It is still waiting for the checker's approval.",
  receiptSubmit: "Receipts submitted. They are waiting for the checker's approval.",
  receiptApprove: "Receipt approved. It can now be allocated against the customer's dues.",
  receiptReject: "Receipt rejected. Your remark is saved with it, and the maker can see it.",
  receiptReturn: "Receipt pushed back to the maker for correction, with your remark.",
  receiptResubmit: "Receipt corrected and resubmitted for the checker's approval.",
  allocationPost: "Allocation posted against the selected dues.",
  collateralMasterCreate: "Security class created in SAP.",
  collateralMasterUpdate: "Security class changes saved in SAP.",
  collateralMasterDelete: "Security class deleted from SAP.",
  customerRequestApprove: "Customer request approved and the customer created in SAP.",
  customerRequestReject: "Customer request rejected. Your reason is saved with it.",
  customerRequestReturn: "Customer request returned to the maker for correction, with your remarks.",
  customerRequestReverse: "Customer approval reversed, with your reason.",
  prepaymentSubmit: "Prepayment request submitted for the checker's approval.",
  prepaymentApprove: "Prepayment approved.",
  prepaymentReject: "Prepayment rejected. Your remarks are saved with it.",
  prepaymentPushBack: "Prepayment pushed back to the maker for correction, with your remarks.",
  prepaymentResubmit: "Prepayment corrected and resubmitted for the checker's approval.",
};
const DECISION = {
  Approve: "Request approved.",
  Reject: "Request rejected. Your remark is saved with it, and the maker can see it.",
  Pushback: "Request pushed back to the maker for correction, with your remark.",
};

export function successMessage(action, payload = {}, result = {}) {
  if (result.message) return result.message;
  if (action === "requestDecide") return DECISION[payload.decision] || "Your decision on the request was saved.";
  return DONE[action] || "Your changes were saved, and the workspace now shows the latest data.";
}

/*
 * A refusal the server gave without words of its own (client.js): what the HTTP status
 * means for the user, and the next step. The server's own message is always preferred.
 */
export function httpFailureMessage(status) {
  if (status === 400) return "The request was not accepted. Check the details you entered and try again.";
  if (status === 401) return "Your session has ended. Sign in again to continue; nothing more was sent.";
  if (status === 403) return "Your role is not allowed to do this. Ask a user with the right role, or your administrator.";
  if (status === 404) return "What you asked for was not found. It may have been removed: refresh the page and try again.";
  if (status === 409) return "Someone changed this record while you were working on it. Refresh to see the latest, then try again.";
  if (status === 413) return "What you sent is too large. Attach smaller files and try again.";
  if (status === 429) return "Too many attempts in a short time. Wait a minute, then try again.";
  if (status === 502 || status === 503 || status === 504)
    return "SAP or the LAS server did not answer in time. Check that the VPN is connected, then try again.";
  if (status >= 500) return "The LAS server could not complete this. It may not have been saved: refresh to check, then try again.";
  return `The request was not completed (HTTP ${status}). Refresh the page and try again.`;
}
