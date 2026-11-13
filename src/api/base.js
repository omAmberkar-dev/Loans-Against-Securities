/* Where the API lives (human, 2026-11-13: "we have to hardcode this backend api in the frontend so
   that the url is hit and the data is doing all the crud operations"): the hosted LAS backend
   (Azure), from every page, the local ones too. VITE_API_BASE, when a build sets one, names another.

   Calls go there with the session cookie (cross-origin), so the backend's ALLOWED_ORIGINS must name
   the page's origin: the static website, and http://localhost:5176 / http://127.0.0.1:<PORT> to use
   it from this machine. A page served from the API's own address calls itself. */
export const HOSTED_API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const BUILT = String(import.meta.env?.VITE_API_BASE || HOSTED_API).trim().replace(/\/+$/, "");

export function apiBaseFor(built, location) {
  if (!built || !location) return built || "";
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
