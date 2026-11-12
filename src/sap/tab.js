/*
 * This browser tab's id (human, 2026-11-12: SAP through the browser): sent with every API call
 * (x-las-tab), so the server hands the SAP calls that call causes to this tab, which carries them
 * with its own SAP login (tunnel.js). A new id on every page load, as the SAP login is per tab.
 */
const random = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-${Math.random().toString(16).slice(2, 10)}`;
export const TAB_ID = random();
export const TAB_HEADER = "x-las-tab";
