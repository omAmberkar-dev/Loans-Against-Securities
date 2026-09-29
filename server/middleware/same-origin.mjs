import { DomainError } from "../services/index.mjs";

/* Every mutation is a POST, and a POST whose Origin disagrees with this server's own
   host is refused. The Vite dev proxy rewrites Origin for this reason (vite.config.mjs). */
export function assertSameOrigin(req) {
  if (
    req.method === "POST" &&
    req.headers.origin &&
    req.headers.origin !== `http://${req.headers.host}`
  )
    throw new DomainError("Cross-origin requests are not allowed.", 403);
}
