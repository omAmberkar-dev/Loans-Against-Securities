/*
 * Preload for every test run (scripts/test-suite.mjs and npm run test:all-legacy): a test may only open sockets to
 * this machine. A connection to any other host is refused here, so no test can reach SAP or a real service.
 *
 * Why: tests set SAP_DS4_100_NIIF_PASSWORD to a fake value, while code that reads the real
 * config/sap-services.json can still log on to the real SAP host with it. SAP then counts a failed logon against
 * the shared technical user and locks it after repeated failures (found 2026-12-10, tests/sap-drawdown.test.mjs).
 * Set ALLOW_EXTERNAL_NETWORK=1 only for a deliberate live check.
 */
import net from "node:net";

if (process.env.ALLOW_EXTERNAL_NETWORK !== "1") {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const o = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = String((o && typeof o === "object" ? o.host : args[1]) || "").toLowerCase();
    const local = host === "" || host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".localhost");
    // A unix socket / named pipe has a path, not a host: local too.
    if (!local && !(o && typeof o === "object" && o.path)) {
      // Never the host name in the message: it is the SAP host in practice.
      throw new Error("Blocked by tests/support/no-external-network.mjs: a test tried to connect to a host that is not this machine.");
    }
    return connect.apply(this, args);
  };
}
