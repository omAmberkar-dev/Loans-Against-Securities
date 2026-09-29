import { sendJson } from "../http/response.mjs";
import { effectiveSapMode } from "../integrations/sap/customer.mjs";

/* GET /api/health — unauthenticated; the login page reads the SAP mode from it. */
export function health({ res }) {
  return sendJson(res, 200, {
    status: "ok",
    mode: effectiveSapMode(),
    database: "sqlite",
  });
}
