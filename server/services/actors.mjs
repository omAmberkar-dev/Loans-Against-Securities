/*
 * Who did it, for steps no signed-in LAS user took (docs/ROLE-BASED-USERS.md). Every action is
 * attributed to a role: the backend's own steps (jobs, schedulers, automatic postings) to role
 * "system"; a customer's own action in the portal to the separate "customer" actor, never an LAS role.
 */
export const SYSTEM_ACTOR = Object.freeze({ username: "system", role: "system" });
export const customerActor = (customerCode = "") =>
  Object.freeze({ username: String(customerCode || "customer"), role: "customer" });
