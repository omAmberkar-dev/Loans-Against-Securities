/*
 * Stands in for server/integrations/portal-agreement-sync.mjs in the frontend build (vite.config.mjs): the
 * portal's callback secret is the LAS backend's, which keeps the notice and sends it (POST /api/svc/agreement-sent).
 */
import { backend } from "./backend.js";

export const notifyAgreementSent = async (args) => (await backend("/svc/agreement-sent", args)).result;
