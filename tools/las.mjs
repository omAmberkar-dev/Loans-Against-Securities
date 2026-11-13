/*
 * One command to bring LAS up to date and start it (human, 2026-11-13: "whenever I run npm run las
 * first the git pull is performed, then npm i, then npm run dev, so that in a single command I can
 * hand it to a non tech guy too").
 *
 *   npm run las
 *     1. git pull          the latest version from GitHub. If it cannot (no internet, or files
 *                          changed on this machine), it says so in plain words and goes on with the
 *                          version already here, so LAS still starts.
 *     2. npm install       the packages that version needs. If this fails, LAS is not started.
 *     3. npm run dev       starts LAS; it keeps running until this window is closed (or Ctrl+C).
 *
 *   npm run las -- start   (and "Start LAS.cmd", double-clicked)
 *     3. instead: npm run preview: the screens built, served as a static site on .env FE_PORT (3016)
 *        beside the LAS backend on .env PORT (3017), and the browser opened at the screens.
 */
import { spawnSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const startMode = process.argv.includes("start");
// Windows needs a shell to find npm/git (npm.cmd); output goes straight to this window.
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: true });
const step = (n, text) => console.log(`\n=== Step ${n} of 3: ${text} ===\n`);
const stop = (text) => {
  console.error(`\n*** ${text}\n*** LAS was not started. Send a screenshot of this window to the LAS team.\n`);
  process.exit(1);
};

step(1, "getting the latest version (git pull)");
if (!existsSync(path.join(root, ".git"))) {
  console.log("This folder is not a git copy of LAS, so there is nothing to pull. Going on with this version.");
} else {
  const pulled = run("git", ["pull", "--ff-only"]);
  if (pulled.error || pulled.status !== 0)
    console.log(
      "\nCould not get the latest version (no internet, or files were changed on this machine).\n" +
        "Going on with the version already here.",
    );
}

step(2, "installing what LAS needs (npm install)");
const installed = run("npm", ["install", "--no-audit", "--no-fund"]);
if (installed.error || installed.status !== 0) stop("Installing failed (npm install). Check the internet connection and run npm run las again.");

let app;
if (startMode) {
  step(3, "building the screens and starting LAS (npm run preview). Keep this window open while you use LAS; close it to stop.");
  app = spawn("npm", ["run", "preview", "--", "--open"], { cwd: root, stdio: "inherit", shell: true });
} else {
  step(3, "starting LAS (npm run dev). Keep this window open while you use LAS; close it to stop.");
  app = spawn("npm", ["run", "dev"], { cwd: root, stdio: "inherit", shell: true });
}
app.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
