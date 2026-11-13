/*
 * Local runs (human, 2026-11-13: "local dev runs should call local back end, which should also run
 * when it's npm run dev or whatever"): the LAS server on .env's PORT, and the screens beside it,
 * their /api proxied to that server (vite.config.mjs).
 *
 *   node tools/dev.mjs           npm run dev: the server (restarting on changes) and Vite's dev
 *                                server at http://127.0.0.1:5176
 *   node tools/dev.mjs preview   npm run preview: the server, a production build of the screens,
 *                                and Vite's preview server at http://127.0.0.1:4173
 *
 * Only the deployed static site calls the hosted backend (src/api/base.js).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";

const preview = process.argv.includes("preview");
if (preview) {
  const built = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], { stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status || 1);
}
/* A LAS server already answering on .env's PORT (another window, Start LAS.cmd) is used as it is,
   rather than a second one that could not take the port. */
const port = Number(process.env.PORT || (existsSync(".env") ? /^PORT=(\d+)\s*$/m.exec(readFileSync(".env", "utf8"))?.[1] : ""));
const listening = (p) =>
  new Promise((resolve) => {
    if (!p) return resolve(false);
    const c = net.connect({ host: "127.0.0.1", port: p }, () => (c.destroy(), resolve(true)));
    c.on("error", () => resolve(false));
  });
const running = await listening(port);
if (running) console.log(`A LAS server is already running on port ${port}: using it.`);
const children = [
  ...(running ? [] : [spawn(process.execPath, ["--env-file-if-exists=.env", ...(preview ? [] : ["--watch"]), "server/index.mjs"], { stdio: "inherit" })]),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js", ...(preview ? ["preview", "--port", "4173"] : [])], { stdio: "inherit" }),
];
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
