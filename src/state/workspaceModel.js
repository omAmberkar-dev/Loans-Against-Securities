/*
 * Everything derived from the workspace snapshot and the signed-in user: role flags,
 * record lookups, facility lists and portfolio totals.
 */
import { applicationId } from "../utils/display.js";
import { can as canDo } from "../utils/authorizations.js";

export function workspaceModel(workspace) {
  const { data, user } = workspace;
  // Whitelisting (docs/ROLE-BASED-USERS.md): what shows follows the user's grants. `maker` and `checker` stay as
  // the broad flags screens were written with; `can(key)` is the precise check (src/utils/authorizations.js).
  const can = (key) => canDo(user, key);
  const maker = can("proposalCreate") || can("customerRequestSubmit"),
    checker = can("proposalApprove") || can("customerRequestApprove"),
    admin = can("settingsSave");
  const customer = (id) => data.customers.find((c) => c.id === id),
    proposal = (id) => data.proposals.find((p) => p.id === id),
    security = (id) => data.securities.find((s) => s.id === id),
    product = (id) => data.products.find((p) => p.id === id),
    customerName = (pid) => customer(proposal(pid)?.customerId)?.name || pid;
  const customerFor = (pid) => customer(proposal(pid)?.customerId),
    customerCodeOf = (pid) => customerFor(pid)?.customerCode || "—";
  // Mirrors kycDone in server/services/validation.mjs: KYC has cleared once a customer is
  // Verified, whether or not operations has finalised the onboarding yet.
  const kycDone = (s) => s === "Verified" || s === "Ops approved";
  const options = (rows, label = "name") =>
    rows.map((r) => ({ value: r.id, label: r[label] || r.id }));
  const facilities = data.proposals.filter((p) => [70, 80].includes(p.stage));
  const facilityOptions = facilities.map((p) => ({
    value: p.id,
    label: `${applicationId(p.id)} · ${customer(p.customerId)?.name}`,
  }));
  // Mirrors drawable in server/services/commands/loans.mjs: any approved sanction.
  const drawableSanctions = data.proposals.filter(
    (p) => p.stage >= 31 && p.stage <= 80 && !p.returned,
  );
  const total = (key) =>
    Object.values(data.valuations).reduce((a, v) => a + v[key], 0);
  const pending = data.requests.filter((r) => r.status === "Pending"),
    openMargins = data.margins.filter((m) => m.status !== "Resolved");
  return { can, maker, checker, admin, customer, proposal, security, product, customerName, customerFor, customerCodeOf, kycDone, options, facilities, facilityOptions, drawableSanctions, total, pending, openMargins };
}
