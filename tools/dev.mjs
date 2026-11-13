/*
 * Local runs, split like deployment (human, 2026-11-13: "split FE and BE locally like deployment";
 * "3016 is meant to be a static FE. It should never call itself via an API"):
 *
 *   backend   the LAS server (server/index.mjs), the API only, on .env PORT (3017)
 *   frontend  the screens, on .env FE_PORT (3016), calling that backend at its own address
 *             (src/api/base.js); they serve pages only, never an API
 *
 *   node tools/dev.mjs           npm run dev: the backend (restarting on changes) and Vite's dev
 *                                server for the screens
 *   node tools/dev.mjs preview   npm run preview: the backend, a production build of the screens,
 *                                and those static files served as they are
 *   node tools/dev.mjs preview --open   the same, and the browser opened at the screens
 *
 * Only the deployed static site calls the hosted backend (src/api/base.js).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";

const preview = process.argv.includes("preview");
const open = process.argv.includes("--open");
const dotenv = existsSync(".env") ? readFileSync(".env", "utf8") : "";
const fromEnv = (name, fallback) => Number(process.env[name] || new RegExp(`^${name}=(\\d+)\\s*$`, "m").exec(dotenv)?.[1] || fallback);
const apiPort = fromEnv("PORT", 0);
const fePort = fromEnv("FE_PORT", 3016);
if (!apiPort) {
  console.error("PORT (the LAS backend's port, e.g. 3017) is not set in .env.");
  process.exit(1);
}
if (apiPort === fePort) {
  console.error(`PORT and FE_PORT are both ${apiPort} in .env: the backend and the screens need a port each (e.g. PORT=3017, FE_PORT=3016).`);
  process.exit(1);
}
if (preview) {
  const built = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], { stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status || 1);
}
/* A LAS backend already answering on PORT (another window) is used as it is, rather than a second
   one that could not take the port. */
const listening = (p) =>
  new Promise((resolve) => {
    const c = net.connect({ host: "127.0.0.1", port: p }, () => (c.destroy(), resolve(true)));
    c.on("error", () => resolve(false));
  });
const running = await listening(apiPort);
if (running) console.log(`A LAS backend is already running on port ${apiPort}: using it.`);
const children = [
  ...(running ? [] : [spawn(process.execPath, ["--env-file-if-exists=.env", ...(preview ? [] : ["--watch"]), "server/index.mjs"], { stdio: "inherit" })]),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js", ...(preview ? ["preview"] : [])], { stdio: "inherit" }),
];
const page = `http://127.0.0.1:${fePort}`;
console.log(`\nLAS screens: ${page}   (backend API: http://127.0.0.1:${apiPort}/api)\n`);
if (open)
  setTimeout(
    () => spawn(process.platform === "win32" ? "cmd" : "xdg-open", process.platform === "win32" ? ["/c", "start", "", page] : [page], { stdio: "ignore", detached: true }).unref(),
    4000,
  );
function stop() {
  children.forEach((c) => c.kill());
}
process.on("SIGINT", () => {
  stop();
  process.exit();
});
process.on("SIGTERM", () => {
  stop();
  process.exit();
});
children.forEach((c) =>
  c.on("exit", (code) => {
    stop();
    process.exit(code || 0);
  }),
);
