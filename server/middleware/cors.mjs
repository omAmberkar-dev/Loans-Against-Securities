/* A frontend hosted on another origin (the Azure Storage static website) is named in the LINK/ALLOWED_ORIGINS
   row of SAP's URL master, comma-separated, e.g. https://fslasweb.z29.web.core.windows.net (.env ALLOWED_ORIGINS
   only when the URL master is off). Only those origins may call the API from a browser, with the session
   cookie. Unset: same-origin only, as before. */
/* Locally the frontend is its own static server on .env FE_PORT (human, 2026-11-13: "split FE and
   BE locally like deployment"; vite.config.mjs): that page is allowed too, by either local name. */
import { urlConfigOn, urlRow } from "../integrations/url-config.mjs";

const localFrontend = () => {
  const p = String(process.env.FE_PORT || "").trim();
  return /^\d+$/.test(p) ? [`http://127.0.0.1:${p}`, `http://localhost:${p}`] : [];
};
/* SAP only (integrations/url-config.mjs): once the server reads its addresses from SAP, the hosted origins are the
   row LINK / ALLOWED_ORIGINS of the URL master (comma-separated) and .env ALLOWED_ORIGINS is not read. */
const configuredOrigins = () => (urlConfigOn() ? urlRow("LINK", "ALLOWED_ORIGINS")?.url || "" : process.env.ALLOWED_ORIGINS || "");
const allowed = () => [
  ...configuredOrigins()
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
  ...localFrontend(),
];
export const isAllowedOrigin = (origin) => !!origin && allowed().includes(origin);

/* Adds the CORS headers for an allowed origin; answers its preflight (OPTIONS). True when the
   request is finished. */
export function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) return false;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Expose-Headers", "X-Access-Changed, X-Session-Token"); // the screens read them (src/api/client.js)
  res.setHeader("Vary", "Origin");
  if (req.method !== "OPTIONS") return false;
  res.writeHead(204, {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", // Users & roles (src/api/admin.js) saves with PUT, PATCH and DELETE
    "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "Content-Type, Authorization, X-Bridge-User",
    "Access-Control-Max-Age": "600",
  });
  res.end();
  return true;
}
