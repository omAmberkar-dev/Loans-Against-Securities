/*
 * The applications the maker has sent to the checker (2026-11-23; services/sent-to-checker.mjs, kept by
 * integrations/sent-to-checker-store.mjs). The browser, where the SAP routes run, reads and records the send through here.
 *
 *   GET  /api/sent-to-checker            { ids: [applicationId, ...] }  the sent and not yet decided
 *   POST /api/sent-to-checker            { id, sent }  sent true: the maker sent it; false: the checker decided it
 *
 * Only a maker, a checker or an admin may record a send; any signed-in user may read the list.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { readSentIds, writeSentId } from "../integrations/sent-to-checker-store.mjs";
import { DomainError } from "../services/errors.mjs";
import { permissions } from "../services/permissions.mjs";

const ID = /^[A-Za-z0-9]{1,10}\/[A-Za-z0-9]{1,20}$/;

export async function getSentToChecker({ res }) {
  return sendJson(res, 200, { ids: await readSentIds() });
}

export async function postSentToChecker({ req, res, user }) {
  if (!permissions.sentToChecker.includes(user.role)) throw new DomainError(`You are signed in as ${user.role}: only a maker sends an application to the checker.`, 403);
  const b = await readJsonBody(req);
  const id = String(b?.id ?? "");
  if (!ID.test(id)) throw new DomainError("Name the application (company code / request number).", 400);
  if (typeof b?.sent !== "boolean") throw new DomainError("sent: true or false.", 400);
  await writeSentId(id, user.username, b.sent);
  return sendJson(res, 200, { ok: true });
}
