/*
 * Stands in for server/integrations/portal-sync.mjs in the frontend build (vite.config.mjs): the
 * Customer Onboarding portal's key stays on the LAS backend, which makes these calls to the portal
 * as the signed-in user (POST /api/svc/portal-notify; server/controllers/frontend-services.controller.mjs).
 */
import { backend } from "./backend.js";

export const notifyPortal = async (body) => (await backend("/svc/portal-notify", { notification: body })).result;
