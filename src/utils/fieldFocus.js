/*
 * Taking the user to the field that is wrong (human, 2026-10-19: "if something is not filled
 * then go to that field and show the user where the thing is going wrong"): the field is
 * scrolled into the middle of the view, its control takes focus, and it flashes red once.
 * `target` is an element or a field name, found as [data-field="name"] inside `root`.
 */
const CONTROL = 'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])';

export function flagField(target, root = document) {
  const el = typeof target === "string" ? root?.querySelector(`[data-field="${target}"]`) : target;
  if (!el) return false;
  el.scrollIntoView?.({ block: "center", behavior: "smooth" });
  // The control that is wrong, else the field's first one.
  const control = el.matches?.(CONTROL) ? el : el.querySelector?.('[aria-invalid="true"]') || el.querySelector?.(CONTROL);
  control?.focus?.({ preventScroll: true });
  el.classList.remove("field-flash");
  void el.offsetWidth; // restart the animation on a second flag
  el.classList.add("field-flash");
  setTimeout(() => el.classList.remove("field-flash"), 1800);
  return true;
}

/* After a render (a tab switch, an error message appearing), then flag. */
export const flagFieldSoon = (target, root) => setTimeout(() => flagField(target, root), 0);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/*
 * Which of `fields` ({ name, label }) a server message is about: the one the server named
 * (error.field), else the one whose label the message mentions ("Select an interest
 * category." → Interest category), the longest label first so "Collateral value" wins over
 * "Collateral".
 */
export function fieldOfError(error, fields) {
  const list = fields.filter((f) => f.name && f.label);
  if (error?.field && list.some((f) => f.name === error.field)) return error.field;
  const message = String(error?.message || error || "");
  const byLength = [...list].sort((a, b) => b.label.length - a.label.length);
  return byLength.find((f) => new RegExp(`\\b${escape(f.label.trim())}`, "i").test(message))?.name || "";
}
