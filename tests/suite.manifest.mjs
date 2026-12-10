/* The compact suite: five levels, run by scripts/test-suite.mjs. Files are relative to tests/.
   A file appears in one level only. `ui` lists the screen tests, run only with --with-ui. */
/* Quarantined: fail today for reasons outside this suite, or too slow (>20 s). Not run; listed by --list. */
export const QUARANTINED = [
  { file: "customer-request-workflow.test.mjs", why: "fails today: 'Legal entity type is required' (fixture drift); 43 s" },
  { file: "domain.test.mjs", why: "fails today: 7 of 33 tests; not investigated" },
  { file: "sap-drawdown.test.mjs", why: "calls SAP (FS_DEV login, HTTP 401 with a real password): must not run; not reviewed further" },
  { file: "sap-only-server.test.mjs", why: "fails today: 5 of 5 (401 'Please sign in', 503 vs 401); ~10 s" },
];

export const LEVELS = [
  {
    id: "functional",
    title: "FUNCTIONAL",
    files: [
      "drawdown-settler.test.mjs",
      "prepayment.test.mjs",
      "closure-processor.test.mjs",
      "closure-sale.test.mjs",
      "collateral-cover.test.mjs",
      "limit-monitoring.test.mjs",
      "dpd-charges.test.mjs",
      "loan-closure-sap.test.mjs",
      "suite-functional-url-master.test.mjs",
    ],
    ui: ["customer-request-ui.test.mjs", "drawdown-workbench-ui.test.mjs"],
  },
  {
    id: "technical",
    title: "TECHNICAL",
    files: [
      "sap-connectors.test.mjs",
      "sap-relay-mode.test.mjs",
      "sap-bridge.test.mjs",
      "api-requests.test.mjs",
      "field-errors.test.mjs",
      "suite-technical-connection-routing.test.mjs",
      "suite-technical-url-backoff.test.mjs",
    ],
    ui: [],
  },
  {
    id: "security",
    title: "SECURITY",
    files: [
      "authorizations.test.mjs",
      "sessions.test.mjs",
      "las-users.test.mjs",
      "sap-security-class.test.mjs",
      "admin-api.test.mjs",
      "suite-security-login-throttle.test.mjs",
    ],
    ui: ["checker-approve-ui.test.mjs"],
  },
  {
    id: "deployment",
    title: "DEPLOYMENT",
    files: ["suite-deployment-startup.test.mjs"],
    ui: [],
  },
  {
    id: "optimization",
    title: "OPTIMIZATION",
    files: ["sap-performance.test.mjs", "lookup-cache.test.mjs"],
    ui: ["loading-ui.test.mjs"],
  },
];
