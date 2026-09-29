/* Working-day and plain-day date arithmetic on ISO dates. */
export function businessDate(start, days, holidays = []) {
  let d = new Date(start + "T12:00:00Z");
  while (days > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (
      ![0, 6].includes(d.getUTCDay()) &&
      !holidays.includes(d.toISOString().slice(0, 10))
    )
      days--;
  }
  return d.toISOString().slice(0, 10);
}
export const addDays = (iso, n) =>
  new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
