/*
 * Server entry point: `npm start` runs this file.
 *
 *   config.mjs     environment
 *   app.mjs        request pipeline
 *   routes/        endpoint table → controllers/
 *   controllers/   HTTP in/out for each endpoint
 *   middleware/    session, same-origin and login throttling
 *   services/      business rules (no HTTP, no SQL)
 *   db/            SQLite connection, repositories and seed data
 *   integrations/  outbound systems (SAP)
 */
import http from "node:http";
import { handleRequest } from "./app.mjs";
import { port } from "./config.mjs";
import {
  effectiveSapMode,
  sapModeWarning,
} from "./integrations/sap/customer.mjs";

const server = http.createServer(handleRequest);
server.listen(port, "127.0.0.1", () => {
  /* The banner names the mode the code will actually take, not the raw variable: SAP_MODE
     is matched exactly, so "Live" or "live " are simulation and must not read as live.
     A value that is neither is called out rather than silently downgraded. */
  const warning = sapModeWarning();
  if (warning) console.warn(`WARNING: ${warning}`);
  console.log(
    `LAS Central running at http://127.0.0.1:${port} · ${effectiveSapMode()}${
      effectiveSapMode() === "live"
        ? " · LIVE SAP: approvals create real, undeletable business partners"
        : ""
    }`,
  );
});
