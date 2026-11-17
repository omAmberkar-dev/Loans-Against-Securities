import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readClosureReady, readFacilityCheck } from "../integrations/sap/loan-closure.mjs";
import { today } from "../services/validation.mjs";
import { DomainError } from "../services/errors.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

/*
 * GET /api/closure/check?id= — what a facility owes and what the customer holds on it, as SAP says
 * now (services/closure-check.mjs): the maker's Initiate Closure button shows only when the dues are
 * nil. One facility's company code is read, on demand when its popup opens, not with the whole
 * workspace: /api/state carries only the flows that were allocated, and reading every company's dues
 * on each poll would slow every screen. Read only. The Initiate command runs the same check again.
 */
export async function getClosureCheck({ res, url }) {
  const id = String(url.searchParams.get("id") || "").trim();
  if (!id) throw new DomainError("Say which facility to check (id).", 400, { field: "id" });
  const s = await loadWorkspace();
  const p = s.proposals.find((x) => x.id === id);
  if (!p) throw new DomainError(`Facility ${id} is not in SAP.`, 404);
  if (p.stage !== 80) throw new DomainError("Only an active facility can be checked for closure.", 409);
  const check = await readFacilityCheck(s, p, { allocation: sapService("lasAllocation"), master: sapService("trmMaster") });
  return sendJson(res, 200, { source: "sap", id: p.id, ...check });
}

/*
 * GET /api/closure/ready?keyDate= — the facilities ready for closure on the Key Date (default today): every
 * loan matured before it, nothing outstanding in SAP, a customer's excess flagged (services/closure-ready.mjs).
 * The Key Date only stands in for today while the screen is tested; it decides which facilities have matured
 * and nothing else. Read only.
 */
export async function getClosureReady({ res, url }) {
  const keyDate = String(url.searchParams.get("keyDate") || today()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(keyDate) || Number.isNaN(Date.parse(keyDate)))
    throw new DomainError("The Key Date must be a date (YYYY-MM-DD).", 400, { field: "keyDate" });
  const s = await loadWorkspace();
  const ready = await readClosureReady(s, { allocation: sapService("lasAllocation"), master: sapService("trmMaster"), keyDate });
  return sendJson(res, 200, { source: "sap", ...ready });
}
