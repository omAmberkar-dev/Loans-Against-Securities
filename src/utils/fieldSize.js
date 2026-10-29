/*
 * How wide a form field is, from what it holds (human, 2026-10-29): a company code or a
 * percentage is short, a customer name or remarks long. One scale for every form, so the
 * same kind of value is the same width everywhere; the widths themselves are tokens
 * (--field-xs … --field-xl in styles/uniform.css).
 *
 *   xs  codes, percentages, a year, a tick box     sm  dates, quantities, short IDs (PAN, IFSC)
 *   md  amounts, pick lists, numbers with a name   lg  names, emails, addresses
 *   xl  long descriptions                          full  remarks, tables, sections
 */
export const FIELD_SIZES = ["xs", "sm", "md", "lg", "xl", "full"];

/* A field definition (components/Form.jsx) → its size; `size` on the field wins. */
export function fieldSize(f) {
  if (f.size) return f.size;
  if (f.component || f.type === "heading" || f.type === "textarea") return "full";
  if (f.span === 2) return "lg";
  if (f.type === "checkbox" || f.type === "percent") return "xs";
  if (f.type === "date" || f.type === "number") return "sm";
  if (f.type === "amount") return "md";
  if (f.type === "email") return "lg";
  if (f.options || f.load) return "md";
  if (f.compute) return f.format ? "md" : "sm";
  if (f.maxLength) return f.maxLength <= 4 ? "xs" : f.maxLength <= 12 ? "sm" : f.maxLength <= 40 ? "md" : "lg";
  return "md";
}
