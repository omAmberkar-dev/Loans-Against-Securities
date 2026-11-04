/*
 * One screen handing another what to open with (human, 2026-11-04: the Limit Monitoring Report's
 * Do Prepayment opens Prepayment with the facility already selected). Kept in memory only, for
 * the next screen to take once: a reload or a later visit opens that screen as usual.
 */
const waiting = new Map();

export const handOff = (screen, value) => waiting.set(screen, value);

/* What was handed to `screen`, once; undefined when nothing was. */
export function takeHandoff(screen) {
  const value = waiting.get(screen);
  waiting.delete(screen);
  return value;
}
