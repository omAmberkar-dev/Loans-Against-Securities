import { appUrl, appUrlSet } from "../config.mjs";
import { isAllowedOrigin } from "../middleware/cors.mjs";
import { DomainError } from "../services/index.mjs";

/* The request body as JSON, capped at 3 MB unless the route gives its own `limit` (a customer
   document upload: 5 MB as base64, UPLOAD_BODY_LIMIT in services/customer-document-rules.mjs),
   so nothing much larger can be streamed in. An empty body reads as {}. */
export const BODY_LIMIT = 3 * 1024 * 1024;
export async function readJsonBody(req, limit = BODY_LIMIT) {
  let chunks = [],
    size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw new DomainError(`Request exceeds ${Math.round(limit / (1024 * 1024))} MB.`, 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    throw new DomainError("Invalid JSON.");
  }
}

/* Where links in e-mails sent for this request lead: the LAS address the user is on (human,
   2026-11-12: like the API base, it must work both locally and deployed). the LINK/APP_URL row of the URL master wins when set;
   else the page's own origin (the static website, which calls the API cross-origin) when it is an
   allowed or same-host origin; else this server's own address, https behind Azure's front end. */
export function appUrlFor(req) {
  if (appUrlSet()) return appUrl();
  const host = String(req?.headers?.host || "");
  const origin = String(req?.headers?.origin || "").replace(/\/+$/, "");
  if (origin && origin !== "null") {
    let sameHost = false;
    try { sameHost = new URL(origin).host === host; } catch { /* not a URL */ }
    if (sameHost || isAllowedOrigin(origin)) return origin;
  }
  if (!host) return appUrl();
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || (req.socket?.encrypted ? "https" : "http");
  return `${proto}://${host}`;
}
