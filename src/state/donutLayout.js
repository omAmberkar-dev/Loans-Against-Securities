/*
 * Slice angles and leader-line label positions for the Overview's donut (DSA Central's design).
 *
 * Slices run clockwise from 12 o'clock. A label sits on the side of its slice: right for the
 * right half, left for the left half. A book dominated by one or two securities leaves its many
 * small slices bunched at 12 o'clock, where every one would land on the left; the slices near the
 * top ("flexible") are therefore dealt out to both sides, so the two columns carry the same number
 * of labels. Each column is then spread around where its labels want to be (not just pushed
 * down), never closer than `minGap`, so a bunch fans out above and below instead of piling up.
 */
export const TOP_BAND = -0.75; // sin(mid) at or above this (nearer the top than ~±41°) can go either way

export function donutLayout(rows, total, { cy, radius, elbow, height, minGap, margin = 20 }) {
  let a = -Math.PI / 2;
  const slices = rows.map((r, i) => {
    const share = total ? r.value / total : 0,
      s = a;
    a += share * 2 * Math.PI;
    const m = (s + a) / 2;
    return { r, i, share, s, e: a, m, ey: cy + (radius + elbow) * Math.sin(m) };
  });

  const fixed = slices.filter((x) => Math.sin(x.m) > TOP_BAND);
  const flexible = slices.filter((x) => Math.sin(x.m) <= TOP_BAND).sort((p, q) => Math.cos(p.m) - Math.cos(q.m));
  for (const x of fixed) x.side = Math.cos(x.m) >= 0 ? 1 : -1;
  const leftFixed = fixed.filter((x) => x.side < 0).length,
    rightFixed = fixed.length - leftFixed;
  // Left total = right total, as nearly as the numbers allow; the left-most of the top slices go left.
  const toLeft = Math.min(flexible.length, Math.max(0, Math.round((flexible.length + rightFixed - leftFixed) / 2)));
  flexible.forEach((x, k) => (x.side = k < toLeft ? -1 : 1));

  for (const side of [1, -1]) {
    // Top to bottom by where each leaves the ring: a higher start gets a higher label, so lines do not cross.
    const mine = slices.filter((x) => x.side === side).sort((p, q) => Math.sin(p.m) - Math.sin(q.m) || side * (q.m - p.m));
    const lo = margin,
      hi = height - margin,
      ys = mine.map((x) => Math.min(hi, Math.max(lo, x.ey)));
    // Relax: every pair closer than minGap moves apart by half the shortfall each, then back inside the box.
    for (let pass = 0; pass < 400; pass++) {
      let moved = false;
      for (let k = 1; k < ys.length; k++) {
        const d = ys[k] - ys[k - 1];
        if (d < minGap - 1e-6) {
          const push = (minGap - d) / 2;
          ys[k - 1] -= push;
          ys[k] += push;
          moved = true;
        }
      }
      for (let k = 0; k < ys.length; k++) ys[k] = Math.min(hi, Math.max(lo, ys[k]));
      if (!moved) break;
    }
    // Clamping can leave a last overlap at an edge: settle it downward from the top, then upward from the bottom.
    for (let k = 1; k < ys.length; k++) ys[k] = Math.max(ys[k], ys[k - 1] + minGap);
    for (let k = ys.length - 2; k >= 0; k--) ys[k] = Math.min(ys[k], ys[k + 1] - minGap);
    mine.forEach((x, k) => (x.y = ys[k]));
  }
  return slices;
}
