/*
 * The maker's Edit of a drawdown, from its pop-up on any screen (human, 2026-11-20): the pop-up has no editor of
 * its own, so it asks the Loan & Drawdowns page that is open (LoanDrawdownsMaker.jsx), which opens the drawdown
 * form with its fees and charges. Returns false when that page is not open.
 */
const listeners = new Set();
export function subscribeDrawdownEdit(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function requestDrawdownEdit(record) {
  if (!listeners.size) return false;
  listeners.forEach((listener) => listener(record));
  return true;
}
