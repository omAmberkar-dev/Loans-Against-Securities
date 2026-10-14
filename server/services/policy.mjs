/* Lending policy: defaults, workspace migration and the LTV / cure-band lookups. */
import { PLEDGE_FINAL, seed } from "../workspace/seed.mjs";
/*
 * Workspaces created before a policy field existed still load, so every new setting
 * is filled in from the shipped defaults rather than read as undefined — an undefined
 * maintenance buffer would silently restore the old "called the moment you tick down"
 * behaviour, and an undefined concentration cap would zero every facility's cover.
 */
export const DEFAULTS = seed().settings;
/* Bumped whenever a field is added that older workspaces will not carry. The marker
   lets `migrate` be called from the hot paths — `valuation` runs once per facility per
   snapshot — and still cost one comparison after the first pass. */
export const POLICY_VERSION = 3;
/* The customer's own business identifier, sequential because people read it out and
   quote it — unlike `id()`, which is random and stays the internal key and the SAP
   idempotency token. The counter lives in the workspace so the allocation is inside
   whichever transaction is already open, and two customers cannot take one code. */
export function allocateCustomerCode(s) {
  s.counters.customerCode += 1;
  return `LASC-${String(s.counters.customerCode).padStart(6, "0")}`;
}
export function migrate(s) {
  if (s.policyVersion === POLICY_VERSION) return s;
  for (const [k, v] of Object.entries(DEFAULTS))
    if (s.settings[k] === undefined)
      s.settings[k] =
        Array.isArray(v) || (v && typeof v === "object")
          ? structuredClone(v)
          : v;
  for (const k of ["mandates", "presentations"]) if (!s[k]) s[k] = [];
  for (const c of s.collateral)
    if (c.pledgeStage === undefined)
      c.pledgeStage = c.status === "Pledged" ? PLEDGE_FINAL : 0;
  for (const sec of s.securities) {
    if (sec.issuer === undefined) sec.issuer = sec.name;
    if (sec.group === undefined) sec.group = "Group 1";
  }
  if (!s.counters) s.counters = { customerCode: 0 };
  if (s.counters.customerCode === undefined) s.counters.customerCode = 0;
  for (const c of s.customers) {
    if (c.sapCustomer === undefined) c.sapCustomer = c.sapRef ?? "";
    delete c.sapRef;
    /* "Verified" was the end of onboarding before the operations gate existed. A
       workspace saved then has customers that no historical user could have walked
       through a stage that did not exist, so they are promoted rather than stranded. */
    if (c.status === "Verified") {
      c.status = "Ops approved";
      c.opsApprovedBy ??= "migrated";
    }
    c.verifiedBy ??= "";
    c.opsApprovedBy ??= "";
    for (const k of ["city", "state", "pincode"])
      if (c[k] === undefined) c[k] = "";
    if (!c.customerCode)
      c.customerCode =
        c.status === "Ops approved" ? allocateCustomerCode(s) : "";
  }
  s.policyVersion = POLICY_VERSION;
  return s;
}
/* The initial lending value: the most that may be drawn against a rupee of this
   collateral. */
export function ltv(s, type) {
  return (
    {
      Equity: s.settings.equityLtv,
      "Equity MF": s.settings.equityMfLtv,
      "Debt MF": s.settings.debtLtv,
      Insurance: s.settings.insuranceLtv,
    }[type] || 0
  );
}
/* The maintenance lending value: exposure above this is a margin call. Capped at 95%
   so a large buffer on an already-high debt LTV can never imply cover above market. */
export function maintenanceLtv(s, type) {
  const base = ltv(s, type);
  return base ? Math.min(95, base + (s.settings.maintenanceBuffer || 0)) : 0;
}
/*
 * Working days allowed to cure a breach, graded by how bad it is.
 *
 * Severity is the shortfall as a percentage of the facility's maintenance value, not
 * the absolute LTV that published ladders like Mirae's are written against. Those
 * ladders work because the lender calls the moment exposure passes the eligible limit,
 * so the LTV at the moment of breach is pinned to the product's own LTV. Once a
 * maintenance buffer exists, an absolute ladder breaks in two ways: bands below the
 * maintenance level can never fire, and one ladder cannot serve a 65%-maintenance
 * equity pool and a 95%-maintenance debt pool at the same time. Measuring how far past
 * the line the facility has gone is independent of what it holds.
 */
export function cureDaysFor(s, severityPct) {
  for (const band of s.settings.marginBands || [])
    if (severityPct <= band.upto) return band.days;
  return s.settings.marginDays;
}
