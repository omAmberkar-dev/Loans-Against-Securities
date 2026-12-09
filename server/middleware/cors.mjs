/* A frontend hosted on another origin (the Azure Storage static website) is named in ALLOWED_ORIGINS,
   comma-separated, e.g. https://fslasweb.z29.web.core.windows.net. Only those origins may call the
   API from a browser, with the session cookie. Unset: same-origin only, as before. */
/* Locally the frontend is its own static server on .env FE_PORT (human, 2026-11-13: "split FE and
   BE locally like deployment"; vite.config.mjs): that page is allowed too, by either local name. */
const localFrontend = () => {
  const p = String(process.env.FE_PORT || "").trim();
  return /^\d+$/.test(p) ? [`http://127.0.0.1:${p}`, `http://localhost:${p}`] : [];
};
const allowed = () => [
  ...(process.env.ALLOWED_ORIGINS || "")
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
  res.setHeader("Vary", "Origin");
  if (req.method !== "OPTIONS") return false;
  res.writeHead(204, {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "Content-Type, Authorization, X-Bridge-User",
    "Access-Control-Max-Age": "600",
  });
  res.end();
  return true;
}
