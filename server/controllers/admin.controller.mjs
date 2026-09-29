import { inTransaction } from "../db/workspace.repository.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError, migrate, resetWorkspace } from "../services/index.mjs";

/*
 * POST /api/admin/reset — administrator reset. Not a command(): it is not part of any
 * workflow, needs no maker/checker separation, and deletes across every collection at
 * once — routing it through the workflow engine would only disguise what it is. The
 * typed confirmation is required server-side as well as in the dialog, so nothing can
 * reset the workspace by accident, including a stray request.
 */
export async function reset({ req, res, user }) {
  if (user.role !== "admin")
    throw new DomainError("Only an administrator can reset the workspace.", 403);
  const b = await readJsonBody(req);
  if (b.confirm !== "RESET")
    throw new DomainError("Type RESET to confirm the workspace reset.");
  const removed = inTransaction((s) => resetWorkspace(migrate(s), user));
  return sendJson(res, 200, { ok: true, removed });
}
