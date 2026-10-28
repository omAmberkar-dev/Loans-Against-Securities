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
