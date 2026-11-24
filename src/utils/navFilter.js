/*
 * A filter carried from one screen to another (human, 2026-11-24: the Overview's graphs and figures open the
 * page showing only what they stand for, not the whole page). The Overview stores a preset naming the table it is
 * for, then navigates; that table reads the preset when it opens and clears it. A preset nobody picks up
 * expires after a minute, so a later visit to the page is never filtered by an old click.
 *
 *   preset { table, search?, status?, classification?, columns?, filter? }  (what each table understands)
 */
const KEY = "las-nav-filter";
const LIVE_MS = 60 * 1000;

function read() {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return v && Date.now() - v.at < LIVE_MS ? v : null;
  } catch {
    return null;
  }
}

/* Store `preset` for the table it names, then open `target` (the page's route, as go() takes it). */
export function goFiltered(go, target, preset) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...preset, at: Date.now() }));
  } catch {
    /* No storage: the page opens unfiltered. */
  }
  go(target);
}

/* The preset for this table, or null; reading does not clear it (a screen may render twice while it opens). */
export const peekNavFilter = (table) => {
  const v = read();
  return v && v.table === table ? v : null;
};

export function clearNavFilter(table) {
  const v = read();
  if (v && v.table === table) {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* Nothing stored. */
    }
  }
}
