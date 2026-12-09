/*
 * Builds las-backend.zip for the Azure Function App (Deployment Center → upload the zip).
 * Fast: stages only what the server runs (host.json, api/, server/, config/, src/ and the runtime
 * dependencies: nodemailer, mysql2, ws for SAP Bridge) in a temp folder, so the project's own node_modules is untouched.
 *   npm run pack:backend
 */
import { cpSync, readdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const stage = mkdtempSync(path.join(tmpdir(), "las-backend-"));
// Windows' own tar (bsdtar) writes a correct zip; Git Bash's GNU tar would not.
const sysTar = path.join(process.env.SystemRoot || "C:\Windows", "System32", "tar.exe");
const tarBin = process.platform === "win32" && existsSync(sysTar) ? sysTar : "tar";
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" && cmd === "npm" });

try {
  for (const item of ["host.json", "api", "server", "config", "src"]) cpSync(path.join(root, item), path.join(stage, item), { recursive: true });
  writeFileSync(
    path.join(stage, "package.json"),
    JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: "module", dependencies: { nodemailer: pkg.dependencies.nodemailer, mysql2: pkg.dependencies.mysql2, ws: pkg.dependencies.ws } }, null, 2),
  );
  run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], stage);
  const out = path.resolve(root, process.argv[2] || "las-backend.zip");
  if (existsSync(out)) rmSync(out);
  run(tarBin, ["-a", "-c", "-f", out, ...readdirSync(stage)], stage);
  console.log(`\nBuilt ${out}\nUpload it in Function App → Deployment Center → Browse → Save.`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
