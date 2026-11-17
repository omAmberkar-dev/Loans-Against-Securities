/*
 * The single entry point for every business command. Checks the role, migrates the
 * workspace, dispatches to the handler for the action and writes the audit row.
 */
import { DomainError } from "../errors.mjs";
import { audit } from "../ledger.mjs";
import { permissions } from "../permissions.mjs";
import { migrate } from "../policy.mjs";
import { applyPrincipal, repaymentSchedule } from "../schedule.mjs";
import { check, find } from "../validation.mjs";
import { customerCommands } from "./customers.mjs";
import { applicationCommands } from "./applications.mjs";
import { collateralCommands } from "./collateral.mjs";
import { loanCommands } from "./loans.mjs";
import { closureCommands } from "./closure.mjs";
import { collectionsCommands } from "./collections.mjs";
import { riskCommands } from "./risk.mjs";
import { operationsCommands } from "./operations.mjs";
import { settingsCommands } from "./settings.mjs";
import { collateralMasterCommands } from "./collateral-master.mjs";
const handlers = {
  ...customerCommands,
  ...applicationCommands,
  ...collateralCommands,
  ...loanCommands,
  ...closureCommands,
  ...collectionsCommands,
  ...riskCommands,
  ...operationsCommands,
  ...settingsCommands,
  ...collateralMasterCommands,
};
export function command(s, u, action, b, pre) {
  check(
    permissions[action]?.includes(u.role),
    "Your role cannot perform this action.",
  );
  migrate(s);
  for (const loan of s.loans) {
    if (!loan.schedule) {
      loan.schedule = repaymentSchedule(
        loan,
        find(s.proposals, loan.proposalId),
      );
      applyPrincipal(loan, loan.original - loan.principal);
    }
  }
  const handler = handlers[action];
  if (!handler) throw new DomainError("Unknown action.");
  const entity = handler(s, u, b, { action, pre }) || b.id || "Workspace";
  audit(s, u, action, entity, b.reference || b.reason || "");
  return { id: entity };
}
