import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/* Deployment checks that need no SAP: the server refuses to start without a valid mode or PORT,
   config files parse, the documented settings match the ones the code reads. Nothing listens. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

function startWith(extra) {
  const env = { ...process.env };
  for (const name of ["SAP_CONNECTION_MODE", "PORT", "FUNCTIONS_CUSTOMHANDLER_PORT", "WEBSITE_SITE_NAME", "SAP_RELAY_URL"]) delete env[name];
  Object.assign(env, extra);
  return spawnSync(process.execPath, ["server/index.mjs"], { cwd: root, env, encoding: "utf8", timeout: 20000 });
}

test("without SAP_CONNECTION_MODE the server refuses to start and says so", () => {
  const r = startWith({ PORT: "3999" });
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /SAP_CONNECTION_MODE is not set/);
});

test("an unknown SAP_CONNECTION_MODE is refused before anything listens", () => {
  const r = startWith({ SAP_CONNECTION_MODE: "guess", PORT: "3999" });
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /is not a connection mode/);
});

test("without PORT (and no Functions custom-handler port) the server refuses to start", () => {
  const r = startWith({ SAP_CONNECTION_MODE: "direct" });
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /PORT is not set to a port number/);
});

test("the Azure custom-handler port is used before PORT, and the mode is still checked first", () => {
  const index = read("server/index.mjs");
  assert.ok(index.indexOf("FUNCTIONS_CUSTOMHANDLER_PORT") < index.indexOf("const listenPort"), "listen port reads the Functions port");
  assert.match(index, /const listenPort = functionsPort \|\| port;/);
  assert.ok(index.indexOf("assertConnectionMode()") < index.indexOf("portProblem()"), "mode is checked before the port");
});

test("every config JSON file parses", () => {
  const dir = path.join(root, "config");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const f of files) assert.doesNotThrow(() => JSON.parse(read(path.join("config", f))), f);
});

test(".env.example documents every setting the deployment depends on, and the code reads it", () => {
  const example = read(".env.example");
  const documented = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const must = ["SAP_CONNECTION_MODE", "SAP_RELAY_URL", "PORT", "FE_PORT", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"];
  const sources = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith(".mjs")) sources.push(readFileSync(p, "utf8"));
    }
  };
  walk(path.join(root, "server"));
  const code = sources.join("\n");
  for (const name of must) {
    assert.ok(documented.has(name), `${name} is documented in .env.example`);
    assert.match(code, new RegExp(`\\b${name}\\b`), `${name} is read by the server`);
  }
});

test("the Vite config exists and names the front-end port setting", () => {
  const vite = path.join(root, "vite.config.mjs");
  assert.ok(existsSync(vite));
  assert.match(readFileSync(vite, "utf8"), /FE_PORT|port/);
});
