/*
 * GET /api/pushback-history?type=<entity type>&key=<record id> — every pushback of one record, oldest first, read from SAP's
 * return tables (sap/pushback-log.mjs). Any signed-in LAS user may read it; the record's own page decides who sees it.
 */
import { DomainError } from "../services/index.mjs";
import { sendJson } from "../http/response.mjs";
import { pushbackHistory, PUSHBACK_TYPES } from "../integrations/sap/pushback-log.mjs";

const TYPES = new Set(Object.values(PUSHBACK_TYPES));

export async function getPushbackHistory({ res, url }) {
  const type = String(url.searchParams.get("type") || "").trim().toUpperCase();
  const key = String(url.searchParams.get("key") || "").trim();
  if (!TYPES.has(type)) throw new DomainError(`Unknown record type for a pushback log: ${type || "none given"}.`, 400);
  if (!key || key.length > 40) throw new DomainError("Give the record's id (up to 40 characters).", 400);
  sendJson(res, 200, { type, key, rounds: await pushbackHistory(type, key) });
}
