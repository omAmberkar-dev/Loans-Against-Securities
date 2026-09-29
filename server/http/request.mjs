import { DomainError } from "../services/index.mjs";

/* The request body as JSON, capped at 3 MB so a document upload (2 MB, base64) fits and
   nothing much larger can be streamed in. An empty body reads as {}. */
export async function readJsonBody(req) {
  let chunks = [],
    size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024)
      throw new DomainError("Request exceeds 3 MB.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    throw new DomainError("Invalid JSON.");
  }
}
