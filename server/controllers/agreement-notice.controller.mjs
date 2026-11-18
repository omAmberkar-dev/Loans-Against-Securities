/*
 * What the portal has been told about an agreement, for LAS's screens (integrations/portal-agreement-notice.mjs,
 * contract v2):
 *
 *   GET  /api/agreement-notice?agreementId=   { notice: { state, attempts, lastError, at } | null, renewal: { state, requestedAt, note } | null }
 *   POST /api/agreement-notice/resend         { agreementId }  a notice the portal refused for good, sent again (checker / admin)
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { noticeStatus, resendNotice } from "../integrations/portal-agreement-notice.mjs";
import { DomainError } from "../services/index.mjs";
import { readStore } from "../workspace/portal-agreement-store.mjs";

const idOf = (v) => {
  const id = String(v ?? "").trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new DomainError("agreementId is not valid.");
  return id;
};

export async function getAgreementNotice({ res, url }) {
  const id = idOf(url.searchParams.get("agreementId"));
  const store = readStore();
  const r = store.renewals[id];
  return sendJson(res, 200, { notice: noticeStatus(id, store), renewal: r?.state === "requested" ? { state: r.state, requestedAt: r.requestedAt, note: r.note || "" } : null });
}

export async function postAgreementNoticeResend({ req, res, user }) {
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker or admin sends the notice again.`, 403);
  const id = idOf((await readJsonBody(req))?.agreementId);
  if (!(await resendNotice(id))) throw new DomainError("This agreement has no failed notice to send again.", 409);
  return sendJson(res, 200, { ok: true, notice: noticeStatus(id) });
}
