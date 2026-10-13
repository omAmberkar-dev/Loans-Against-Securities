import { sendJson } from "../http/response.mjs";

/* GET /api/health — unauthenticated. */
export function health({ res }) {
  return sendJson(res, 200, {
    status: "ok",
    database: "sqlite",
  });
}
