/*
 * A drawdown a customer requested on the Customer Onboarding portal (human, 2026-11-16): Customer →
 * LAS maker (verifies) → checker (approves). The stage SAP has no field for is LAS's
 * (server/workspace/portal-drawdown-store.mjs); one list of what each stage means, for the server
 * (the checker's guard, server/integrations/portal-drawdown-guard.mjs) and the screens.
 */
export const PORTAL_STAGES = { maker: "maker", checker: "checker", returned: "returned" };
export const PORTAL_STAGE_LABELS = {
  maker: "With maker",
  checker: "With checker",
  returned: "Returned to customer",
  approved: "Approved",
  rejected: "Rejected",
};

/*
 * Why an LAS command may not act on this portal drawdown now, or "": the checker decides only a
 * request the maker verified and forwarded; a request returned to the customer is corrected by the
 * customer, never through the maker's Edit & Resubmit. `record` is the store's (undefined for a
 * drawdown raised in LAS, which is never held).
 */
export function portalDrawdownHold(record, action) {
  const stage = record?.stage;
  if (action === "requestDecide" && (stage === PORTAL_STAGES.maker || stage === PORTAL_STAGES.returned))
    return stage === PORTAL_STAGES.maker
      ? "This drawdown was requested through the portal and is still with the maker: the maker verifies it and forwards it to the checker before it can be approved or rejected here."
      : "This drawdown was requested through the portal and is returned to the customer for correction: it cannot be decided until the customer resubmits it and the maker forwards it.";
  if (action === "drawdownResubmit" && stage === PORTAL_STAGES.returned)
    return "This drawdown was returned to the customer through the portal: the customer corrects and resubmits it there.";
  // The maker's Edit of a pending drawdown (2026-11-17): not while it is the customer's to correct.
  if (action === "drawdownEdit" && stage === PORTAL_STAGES.returned)
    return "This drawdown was returned to the customer through the portal: the customer corrects and resubmits it there, so it cannot be edited here.";
  return "";
}

/*
 * A portal drawdown's end date (human, 2026-11-17): 36 months from its SANCTION's start date, worked out by
 * LAS, never typed by the customer. LAS refuses a drawdown that ends after its sanction (loans.mjs
 * drawdownRequest), so a sanction ending sooner caps it at its own end date. "" when the sanction has no start.
 * One rule for the server (integrations/portal-drawdowns.mjs), the maker's screens and the portal's form.
 */
export const PORTAL_DRAWDOWN_TENOR_MONTHS = 36;
const OPEN_ENDED = "2999-12-31";
export function portalDrawdownEndDate(sanctionStart, sanctionEnd = "", months = PORTAL_DRAWDOWN_TENOR_MONTHS) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(sanctionStart || ""));
  if (!m) return "";
  const total = Number(m[2]) - 1 + months;
  const year = Number(m[1]) + Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const end = `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(Number(m[3]), last)).padStart(2, "0")}`;
  const cap = String(sanctionEnd || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(cap) && cap < OPEN_ENDED && cap < end ? cap : end;
}
