import { DomainError } from "../services/index.mjs";
import { isAllowedOrigin } from "./cors.mjs";

/* Every mutation is a POST, and a POST whose Origin disagrees with this server's own
   host is refused. The Vite dev proxy rewrites Origin for this reason (vite.config.mjs). */
/* Either scheme: hosted behind https (human, 2026-11-12: Azure App Service) the browser sends
   https://<host>, while the platform's proxy hands this server plain http. */
export function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (req.method === "POST" && origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}` && !isAllowedOrigin(origin))
    throw new DomainError("Cross-origin requests are not allowed.", 403);
}
