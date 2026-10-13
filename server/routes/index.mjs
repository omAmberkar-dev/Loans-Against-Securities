/*
 * Every API endpoint, in one table. `method: "*"` accepts any method. `public` routes
 * need no session; every other /api route is refused 401 without one, including a path
 * that matches nothing (which is 404 only once signed in).
 */
import { reset } from "../controllers/admin.controller.mjs";
import { login, logout, me } from "../controllers/auth.controller.mjs";
import { runCommand } from "../controllers/command.controller.mjs";
import { downloadDocument } from "../controllers/document.controller.mjs";
import { health } from "../controllers/health.controller.mjs";
import { getSanctions } from "../controllers/sanction.controller.mjs";
import {
  getBusinessPartners,
  getCollateralMaster,
  getCompanyCodes,
  getDrawdownProductTypes,
  getDrawdowns,
  getFeeFlowTypes,
  getProductTypes,
  getSanctionCollateralTypes,
} from "../controllers/sap-lookup.controller.mjs";
import {
  getScenario,
  getState,
} from "../controllers/workspace.controller.mjs";

export const routes = [
  { method: "*", path: "/api/health", handler: health, public: true },
  { method: "POST", path: "/api/login", handler: login, public: true },
  { method: "*", path: "/api/me", handler: me },
  { method: "POST", path: "/api/logout", handler: logout },
  { method: "GET", path: "/api/state", handler: getState },
  { method: "GET", path: "/api/scenario", handler: getScenario },
  { method: "GET", path: "/api/sanctions", handler: getSanctions },
  { method: "GET", path: "/api/sap/company-codes", handler: getCompanyCodes },
  { method: "GET", path: "/api/sap/business-partners", handler: getBusinessPartners },
  { method: "GET", path: "/api/sap/product-types", handler: getProductTypes },
  { method: "GET", path: "/api/sap/sanction-collateral-types", handler: getSanctionCollateralTypes },
  { method: "GET", path: "/api/sap/drawdown-product-types", handler: getDrawdownProductTypes },
  { method: "GET", path: "/api/sap/drawdowns", handler: getDrawdowns },
  { method: "GET", path: "/api/sap/fee-flow-types", handler: getFeeFlowTypes },
  { method: "GET", path: "/api/sap/collateral-master", handler: getCollateralMaster },
  { method: "POST", path: "/api/command", handler: runCommand },
  { method: "POST", path: "/api/admin/reset", handler: reset },
  { method: "GET", prefix: "/api/documents/", handler: downloadDocument },
];

export function findRoute(method, pathname) {
  return routes.find(
    (r) =>
      (r.method === "*" || r.method === method) &&
      (r.path ? r.path === pathname : pathname.startsWith(r.prefix)),
  );
}
