/* Where the API lives. For a frontend hosted apart from the API (Azure Storage static website +
   Function App), VITE_API_BASE is set at build time, e.g. https://<function-app>.azurewebsites.net:
   calls then go there and carry the session cookie across origins.

   The same build must also work where the API is the page's own origin (human, 2026-11-12: "make it
   work in both local as well as deployed"): `vite build` always reads .env.production, so a build
   opened from the LAS server on this machine (http://127.0.0.1:<PORT>) or the dev server would
   otherwise call the hosted API, which neither allows that origin (CORS) nor is the local server.
   So the page's own origin is used when it is this machine, or is the API's own address. */
const BUILT = String(import.meta.env?.VITE_API_BASE || "").trim().replace(/\/+$/, "");

export function apiBaseFor(built, location) {
  if (!built || !location) return built || "";
  const host = String(location.hostname || "").toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return "";
  try {
    if (new URL(built).origin === location.origin) return "";
  } catch {
    return "";
  }
  return built;
}

export const API_BASE = apiBaseFor(BUILT, typeof window !== "undefined" ? window.location : null);
export const apiUrl = (path) => API_BASE + "/api" + path;
export const apiCredentials = API_BASE ? "include" : "same-origin";
