/*
 * The Payment Monitor page (integrations/sap/payment-monitor.mjs), after ZFS_DEMO_R010:
 *
 *   GET  /api/sap/payment-monitor?companyCode=   the drawdown deals' disbursement flows, To be
 *                                               posted and Posted (read only, any signed-in user)
 *   POST /api/sap/payment-monitor/initiate { id } Initiate payment for one flow (checker only):
 *                                               SAP's InitiatePayment, a real payment run
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { initiatePayment, readPaymentMonitor } from "../integrations/sap/payment-monitor.mjs";
import { DomainError } from "../services/index.mjs";

export async function getPaymentMonitor({ res, url }) {
  const monitor = await readPaymentMonitor(sapService("paymentMonitor"), { companyCode: url.searchParams.get("companyCode") });
  return sendJson(res, 200, { source: "sap", ...monitor });
}

export async function postInitiatePayment({ req, res, user }) {
  // A payment run is the checker's, as every posting to SAP: refused before the body is read.
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError("Only a checker can initiate a payment.", 403);
  const result = await initiatePayment(sapService("paymentMonitor"), await readJsonBody(req));
  return sendJson(res, 200, { source: "sap", ...result });
}
