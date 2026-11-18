/*
 * The agreement stage's job (integrations/sanction-pipeline.mjs), for LAS's screens:
 *
 *   GET  /api/sanction-pipeline        its last run: what it did, and the applications that failed
 *   POST /api/sanction-pipeline/run    Run now (an admin's): one run at once, answered when it ends
 */
import { sendJson } from "../http/response.mjs";
import { pipelineStatus, runSanctionPipeline } from "../integrations/sanction-pipeline.mjs";
import { DomainError } from "../services/index.mjs";

export async function getSanctionPipeline({ res }) {
  return sendJson(res, 200, pipelineStatus());
}

export async function postSanctionPipelineRun({ res, user }) {
  if (user?.role !== "admin") throw new DomainError(`You are signed in as ${user?.role}, and only an admin runs the agreement job by hand.`, 403);
  return sendJson(res, 200, await runSanctionPipeline());
}
