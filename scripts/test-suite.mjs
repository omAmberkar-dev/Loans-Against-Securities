#!/usr/bin/env node
/* Staged test suite (plan in tests/suite.manifest.mjs).
 *   node scripts/test-suite.mjs                 all five levels, in order
 *   node scripts/test-suite.mjs functional security   named levels only
 *   flags: --with-ui  --bail  --list  --smoke (first file of each level only)
 * Prints only; stores nothing. Exit code 1 when any file fails. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { LEVELS, QUARANTINED } = await import(pathToFileURL(path.join(root, "tests", "suite.manifest.mjs")).href);

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const names = args.filter((a) => !a.startsWith("--"));
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const C = { pass: (s) => paint("32", s), fail: (s) => paint("31;1", s), skip: (s) => paint("33", s), dim: (s) => paint("2", s) };

const unknown = names.filter((n) => !LEVELS.some((l) => l.id === n));
if (unknown.length) {
  console.error(`Unknown level(s): ${unknown.join(", ")}. Levels: ${LEVELS.map((l) => l.id).join(", ")}.`);
  process.exit(2);
}
for (const f of flags) if (!["--with-ui", "--bail", "--list", "--smoke"].includes(f)) {
  console.error(`Unknown flag ${f}. Flags: --with-ui --bail --list --smoke`);
  process.exit(2);
}

const selected = LEVELS.map((level, i) => ({ level, stage: i + 1 })).filter(({ level }) => !names.length || names.includes(level.id));
const filesOf = (level) => {
  const all = [...level.files, ...(flags.has("--with-ui") ? level.ui : [])];
  return flags.has("--smoke") ? all.slice(0, 1) : all;
};
const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

if (flags.has("--list")) {
  let total = 0;
  for (const { level, stage } of selected) {
    const files = filesOf(level);
    total += files.length;
    console.log(`[${stage}/${LEVELS.length}] ${level.title} LEVEL  ${files.length} files${flags.has("--with-ui") ? " (incl. UI)" : ""}`);
    for (const f of files) console.log(`      ${existsSync(path.join(root, "tests", f)) ? "  " : "? "}tests/${f}`);
  }
  console.log(`\n${total} files in the plan. Default run leaves out the *-ui tests (use --with-ui).`);
  console.log("Quarantined (not run):");
  for (const q of QUARANTINED) console.log(`      tests/${q.file}  ${q.why}`);
  process.exit(0);
}

/* Runs one file with the TAP reporter; returns its counts from the TAP summary lines and the full output. */
function runFile(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    // Every test runs behind tests/support/no-external-network.mjs: only this machine can be reached, never SAP.
    const guard = `--import ${pathToFileURL(path.join(root, "tests", "support", "no-external-network.mjs")).href}`;
    const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} ${guard}`.trim() };
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", path.join("tests", file)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      const num = (name) => Number((out.match(new RegExp(`^# ${name} (\\d+)`, "m")) || [, 0])[1]);
      resolve({
        code,
        ms: Date.now() - started,
        tests: num("tests"),
        pass: num("pass"),
        fail: num("fail") + num("cancelled"),
        skipped: num("skipped") + num("todo"),
        out,
      });
    });
  });
}

const runStart = Date.now();
const totals = { files: 0, tests: 0, pass: 0, fail: 0, skipped: 0 };
const summary = [];
const failed = [];
let runningFailures = 0;
const footer = (stage, done, of, pass, fail) =>
  console.log(C.dim(`stage ${stage}/${LEVELS.length} | files ${done}/${of} | pass ${pass} | fail ${fail} | ${fmt(Date.now() - runStart)}`));

for (const { level, stage } of selected) {
  const files = filesOf(level);
  const levelRow = { title: level.title, files: files.length, tests: 0, pass: 0, fail: 0, skipped: 0, ms: 0 };
  console.log(`\n[${stage}/${LEVELS.length}] ${level.title} LEVEL  ${files.length} files  ${"-".repeat(10)}`);
  let done = 0;
  let levelFailures = 0;
  const stageStart = Date.now();
  for (const file of files) {
    const present = existsSync(path.join(root, "tests", file));
    if (!present) {
      console.log(`  ${C.skip("SKIP")}  ${file}  file not found`);
      levelRow.skipped++;
      summary.push(null);
      done++;
      totals.skipped++;
      totals.files++;
      continue;
    }
    console.log(`  ${C.dim("RUN ")}  ${file}`);
    const r = await runFile(file);
    done++;
    totals.files++;
    levelRow.ms += r.ms;
    levelRow.tests += r.tests;
    levelRow.pass += r.pass;
    levelRow.skipped += r.skipped;
    totals.tests += r.tests;
    totals.pass += r.pass;
    totals.skipped += r.skipped;
    const ok = r.code === 0 && r.fail === 0;
    if (!ok) {
      levelRow.fail += Math.max(r.fail, 1);
      totals.fail += Math.max(r.fail, 1);
      levelFailures++;
      runningFailures++;
      failed.push({ file, level: level.title, out: r.out, code: r.code });
    }
    const counts = `${r.tests} tests (${r.pass} pass, ${r.fail} fail, ${r.skipped} skip)`;
    console.log(`  ${ok ? C.pass("PASS") : C.fail("FAIL")}  ${file}  ${counts}  ${(r.ms / 1000).toFixed(1)} s`);
    const passSoFar = totals.pass;
    const failSoFar = totals.fail;
    footer(stage, done, files.length, passSoFar, failSoFar);
  }
  summary.push(levelRow);
  console.log(C.dim(`  level ${level.title}: ${(Date.now() - stageStart) / 1000 | 0} s`));
  if (flags.has("--bail") && levelFailures) {
    console.log(C.fail(`--bail: ${level.title} failed; stopping before the remaining levels.`));
    break;
  }
}

/* Summary table. */
const cols = ["level", "files", "tests", "pass", "fail", "skipped", "time"];
const rows = summary.filter(Boolean).map((r) => [r.title, String(r.files), String(r.tests), String(r.pass), String(r.fail), String(r.skipped), fmt(r.ms)]);
const widths = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i].length)));
const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ");
console.log(`\n${line(cols)}\n${widths.map((w) => "-".repeat(w)).join("  ")}`);
for (const r of rows) console.log(line(r));
console.log(`${"-".repeat(widths.reduce((a, b) => a + b + 2, -2))}`);
console.log(line(["TOTAL", String(totals.files), String(totals.tests), String(totals.pass), String(totals.fail), String(totals.skipped), fmt(Date.now() - runStart)]));

if (failed.length) {
  console.log(C.fail(`\nFAILED FILES (${failed.length}): full output`));
  for (const f of failed) {
    console.log(`\n==== ${f.level} :: ${f.file} (exit ${f.code}) ====`);
    console.log(f.out.trimEnd());
  }
}
console.log(runningFailures ? C.fail(`\nRESULT: FAIL (${runningFailures} file(s))`) : C.pass("\nRESULT: PASS"));
process.exit(runningFailures ? 1 : 0);
