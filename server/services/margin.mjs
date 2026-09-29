/* Daily margin monitoring: opens, deepens and resolves margin calls. */
import { businessDate } from "./calendar.mjs";
import { id, today } from "./validation.mjs";
import { valuation } from "./valuation.mjs";
export function marginScan(s, asOf = today()) {
  for (const p of s.proposals.filter((p) => p.stage === 80)) {
    const v = valuation(s, p.id, true, asOf);
    let m = s.margins.find(
      (m) => m.proposalId === p.id && m.status !== "Resolved",
    );
    if (v.shortfall > 0) {
      if (!m) {
        m = { id: id("MC"), proposalId: p.id, opened: asOf, status: "Open" };
        s.margins.unshift(m);
      }
      m.shortfall = v.shortfall;
      m.ltv = v.ltv;
      m.severity = v.breachSeverity;
      m.cureDays = v.cureDays;
      /*
       * The cure window is graded by how far the LTV has run, so a call is re-cut as
       * the breach worsens — but only ever inwards. A deadline that floated with the
       * market would extend on a small recovery, handing back time on a call the
       * customer is already working to; a deeper breach is a new and more urgent
       * condition, so that does pull the date in.
       */
      const due = businessDate(asOf, v.cureDays, s.settings.holidays);
      if (!m.due || due < m.due) m.due = due;
    } else if (m) {
      m.status = "Resolved";
      m.resolved = asOf;
      m.shortfall = 0;
    }
  }
}
