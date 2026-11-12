/* Where the API lives. Empty (the default) means the page's own origin, as served by the LAS server
   and the dev proxy. For a frontend hosted apart from the API (Azure Storage static website + Function
   App), set VITE_API_BASE at build time, e.g. https://<function-app>.azurewebsites.net: calls then go
   there and carry the session cookie across origins. */
export const API_BASE = String(import.meta.env?.VITE_API_BASE || "").trim().replace(/\/+$/, "");
export const apiUrl = (path) => API_BASE + "/api" + path;
export const apiCredentials = API_BASE ? "include" : "same-origin";
