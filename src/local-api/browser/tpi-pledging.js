/*
 * Stands in for server/integrations/tpi-pledging.mjs in the frontend build: TPI's pledging API and
 * its key stay on the LAS backend (/api/svc/tpi-pledging); the backend keeps its 5-second cache.
 */
import { backend } from "./backend.js";

export const readPledging = async ({ fresh = false } = {}) => (await backend(`/svc/tpi-pledging${fresh ? "?fresh=1" : ""}`)).list;
export const postPledging = (body) => backend("/svc/tpi-pledging", body ?? {});
export const forgetPledging = () => {};
