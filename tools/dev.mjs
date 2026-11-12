import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
/* LAS_API_URL (in the environment or .env) names a hosted LAS backend (human, 2026-11-12: the Azure
   App Service): then only the screens run here, their /api proxied to it (vite.config.mjs); else the
   LAS server runs here too, as before. */
const fromEnvFile = existsSync(".env") ? /^LAS_API_URL=(.*)$/m.exec(readFileSync(".env", "utf8"))?.[1]?.trim() : "";
const hosted = (process.env.LAS_API_URL || fromEnvFile || "").trim();
if (hosted) console.log(`Screens only, at http://127.0.0.1:5176: the LAS API is ${hosted} (LAS_API_URL).`);
const children = [
  ...(hosted
    ? []
    : [
        spawn(process.execPath, ["--env-file-if-exists=.env", "--watch", "server/index.mjs"], {
          stdio: "inherit",
        }),
      ]),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js"], {
    stdio: "inherit",
  }),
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
