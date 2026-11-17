/*
 * Stands in for server/integrations/closure-processor.mjs in the frontend build: the steps of a loan
 * closure (TPI unpledge polling, the email, the SAP DMS copies) run on the LAS backend, never in the
 * browser. An Approve made here asks the backend to run them now (it would otherwise take them at its
 * next timer run); a refusal is not an error here.
 */
import { backend } from "./backend.js";

export const kickClosureProcessor = () => {
  backend("/svc/closure-kick", {}).catch(() => {});
};
