/*
 * What the LAS server's modules expect of Node, for the ones the frontend runs (src/local-api/):
 * `process.env` (empty: the browser has no environment, so each setting is its default) and
 * `Buffer`. Imported first by router.js, before any of those modules.
 */
import { Buffer } from "buffer";

if (typeof globalThis.process === "undefined") globalThis.process = { env: {} };
else if (!globalThis.process.env) globalThis.process.env = {};
if (typeof globalThis.Buffer === "undefined") globalThis.Buffer = Buffer;
