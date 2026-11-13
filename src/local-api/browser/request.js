/*
 * Stands in for server/http/request.mjs in the frontend build: a route run in the browser
 * (src/local-api/router.js) has its body already, and its links are this page's own address.
 */
export const BODY_LIMIT = 3 * 1024 * 1024;
export async function readJsonBody(req) {
  return req?.body && typeof req.body === "object" ? req.body : {};
}
export const appUrlFor = () => (typeof window !== "undefined" ? window.location.origin : "");
