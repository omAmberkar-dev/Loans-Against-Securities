/*
 * Server entry point: `npm start` runs this file.
 *
 *   config.mjs     environment
 *   app.mjs        request pipeline
 *   routes/        endpoint table → controllers/
 *   controllers/   HTTP in/out for each endpoint
 *   middleware/    session, same-origin and login throttling
 *   services/      business rules (no HTTP, no SQL)
 *   workspace/     the workspace read from SAP on every request, sessions, configuration (no database)
 *   integrations/  outbound systems (SAP)
 */
import http from "node:http";
import { handleRequest } from "./app.mjs";
import { port, portProblem } from "./config.mjs";
import { startDrawdownSettler } from "./integrations/sap/drawdown-settler.mjs";
import { startCollateralMonitor } from "./integrations/collateral-monitor.mjs";
import { startLimitMonitor } from "./integrations/limit-monitor.mjs";

const server = http.createServer(handleRequest);
// The port is .env's PORT alone (config.mjs): without one, say so and stop.
if (portProblem()) {
  console.error(portProblem());
  process.exit(1);
}
server.listen(port, "127.0.0.1", () => {
  // LAS always works against SAP: there is no simulation mode (human, 2026-10-13).
  console.log(`LAS Central running at http://127.0.0.1:${port} · SAP: every approval creates real records in SAP`);
  // Settles every LAS drawdown deal SAP still holds as a contract (drawdown-settler.mjs).
  startDrawdownSettler();
  // The daily collateral shortfall run, at config/collateral-monitoring.json's time (IST), with a
  // catch-up shortly after start when today's is due (collateral-monitor.mjs).
  startCollateralMonitor();
  // Limit monitoring's end-of-day check and alert e-mail, after the market's close (limit-monitor.mjs).
  startLimitMonitor();
});
