/*
 * The Customer Onboarding portal's document push (human, 2026-11-20; the portal's LAS-DOCUMENT-PUSH.md):
 *
 *   PUT /api/customer-portal/portal-applications/{id}/documents   X-Portal-Key
 *       { round, documents: [{ id, type, doc_type, original_name, size, content_base64? }] }
 *
 * The list is the application's full set: an entry with content_base64 is stored, one without it keeps the file
 * already held, a held file that is not listed is deleted. The files wait in the portal document store
 * (workspace/portal-document-store.mjs) until the checker's Approve stores them in SAP DMS and T017. Answers
 * 200 { stored, kept, removed } only after the files are on disk; 400 for a bad body, 413 for one too large.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError } from "../services/index.mjs";
import { documentFileProblem } from "../services/customer-document-rules.mjs";
import { documentProblem } from "../services/vendor-request-rules.mjs";
import { replaceHeld } from "../workspace/portal-document-store.mjs";

export const PORTAL_APPLICATION_PREFIX = "/api/customer-portal/portal-applications/";
export const MAX_FILES = 16;
/* 16 files of 5 MB as base64, and the JSON around them. */
const BODY_LIMIT = MAX_FILES * Math.ceil((5 * 1024 * 1024 * 4) / 3) + 1024 * 1024;
const text = (v) => (typeof v === "string" ? v.trim() : "");

/* The body as the store takes it, or a 400 naming what is wrong. */
export function checkPush(body) {
  const bad = (m) => {
    throw new DomainError(m, 400);
  };
  const round = Number(body?.round);
  if (!Number.isInteger(round) || round < 1) bad("round: the application's submission round, a whole number from 1.");
  if (!Array.isArray(body.documents)) bad("documents: the list of the application's documents.");
  if (body.documents.length > MAX_FILES) bad(`documents: at most ${MAX_FILES} files.`);
  const seen = new Set();
  const documents = body.documents.map((d, i) => {
    const at = `documents[${i}]`;
    const id = text(d?.id);
    if (!id || id.length > 100) bad(`${at}.id: the portal's document id.`);
    if (seen.has(id)) bad(`${at}.id: ${id} is listed twice.`);
    seen.add(id);
    if (!text(d.type)) bad(`${at}.type: the document type.`);
    const name = text(d.original_name);
    const size = Number(d.size);
    if (!Number.isInteger(size)) bad(`${at}.size: the file's size in bytes.`);
    const problem = d.content_base64 == null ? documentProblem({ name, size }) : documentFileProblem({ fileName: name, size, content: d.content_base64 });
    if (problem) throw new DomainError(problem, problem.includes("5 MB") ? 413 : 400);
    return { id, type: text(d.type), doc_type: text(d.doc_type), original_name: name, size, ...(d.content_base64 != null && { bytes: Buffer.from(d.content_base64, "base64") }) };
  });
  return { round, documents };
}

export async function putPortalApplicationDocuments({ req, res, url }) {
  const m = /^(\d{1,10})\/documents$/.exec(url.pathname.slice(PORTAL_APPLICATION_PREFIX.length));
  if (!m) throw new DomainError("Portal application not found.", 404);
  const body = await readJsonBody(req, BODY_LIMIT);
  return sendJson(res, 200, await replaceHeld(m[1], checkPush(body)));
}
