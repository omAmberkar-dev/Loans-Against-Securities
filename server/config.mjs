/*
 * Everything the server reads from its environment, in one place. `npm start` and
 * `npm run dev` pass --env-file-if-exists=.env, so a local .env fills these in too;
 * variables already set in the shell win.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

export const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const dataDir = process.env.LAS_DATA_DIR || path.join(rootDir, "data");
export const distDir = path.join(rootDir, "dist");
export const port = Number(process.env.PORT || 3016);
export const demoPassword = process.env.LAS_DEMO_PASSWORD || "LasDemo!2026";
