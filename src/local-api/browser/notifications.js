/*
 * Stands in for server/integrations/notifications.mjs in the frontend build: the shared notification
 * service's key stays on the LAS backend (POST /api/svc/notify), which sends the message.
 */
import { backend } from "./backend.js";

export class NotificationError extends Error {}
const notify = (kind) => async (args) => {
  try {
    return (await backend("/svc/notify", { kind, args })).result;
  } catch (e) {
    throw e.body?.notification ? new NotificationError(e.message) : e;
  }
};
export const notifyRequestApproved = notify("notifyRequestApproved");
export const notifyRequestRejected = notify("notifyRequestRejected");
export const notifyRequestSent = notify("notifyRequestSent");
