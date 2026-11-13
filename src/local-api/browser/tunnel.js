/*
 * Stands in for server/integrations/sap/tunnel.mjs in the frontend build: in the browser every SAP
 * call already starts in this tab (browser/sap-client.js), so there is no tunnel to carry it.
 */
import { sapLoginRefused } from "./sap-client.js";

export const TAB_HEADER = "x-las-tab";
export const REPLY_LIMIT = 0;
export const currentTab = () => null;
export const tabClient = () => null;
export const runInTab = (_req, _user, fn) => fn();
export const tunnelLoginRefused = () => sapLoginRefused();
export const clearTunnelRefusal = () => {};
