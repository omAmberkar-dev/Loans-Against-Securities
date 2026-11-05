import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

/* Saved table layouts on the server, per user (human, 2026-11-05: layouts were not staying
   saved for the maker or the checker). A temporary store; no browser. */
const dir = mkdtempSync(path.join(tmpdir(), "las-layouts-"));
process.env.TABLE_LAYOUTS_STORE = path.join(dir, "table-layouts.json");
const { getTableLayouts, saveTableLayouts } = await import("../server/controllers/table-layouts.controller.mjs");

const res = () => {
  const r = { status: 0, body: null, writeHead(s) { r.status = s; }, end(b) { r.body = JSON.parse(b); } };
  return r;
};
const save = async (username, body) => {
  const r = res();
  await saveTableLayouts({ req: Readable.from([Buffer.from(JSON.stringify(body))]), res: r, user: { username } });
  return r;
};
const read = async (username) => {
  const r = res();
  await getTableLayouts({ res: r, user: { username } });
  return r.body.tables;
};
const layout = (name, columns, isDefault = false) => ({ name, description: "", isDefault, layout: { columns } });

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("a user's layouts and their last choice are kept per table, apart from every other user's", async () => {
  assert.equal((await save("maker", { id: "/:#loans:Facility records", layouts: [layout("Mine", ["bp", "limit"])], selected: "Mine" })).status, 200);
  await save("checker", { id: "/:#loans:Facility records", layouts: [layout("Theirs", ["limit"], true)], selected: "" });
  assert.deepEqual((await read("maker"))["/:#loans:Facility records"].layouts.map((x) => [x.name, x.layout.columns]), [["Mine", ["bp", "limit"]]]);
  assert.equal((await read("maker"))["/:#loans:Facility records"].selected, "Mine");
  assert.deepEqual((await read("checker"))["/:#loans:Facility records"].layouts.map((x) => [x.name, x.isDefault]), [["Theirs", true]]);
  assert.deepEqual(await read("admin"), {});
  // Saving again replaces that table's list; other tables stay.
  await save("maker", { id: "/:#reports:DPD", layouts: [layout("Short", ["dpd"])], selected: "Short" });
  await save("maker", { id: "/:#loans:Facility records", layouts: [], selected: "" });
  const maker = await read("maker");
  assert.deepEqual(Object.keys(maker).sort(), ["/:#loans:Facility records", "/:#reports:DPD"]);
  assert.deepEqual(maker["/:#loans:Facility records"].layouts, []);
});

test("a layout without a name or columns, or no table, is refused and nothing changes", async () => {
  const before = await read("maker");
  await assert.rejects(save("maker", { id: "x", layouts: [{ name: "", layout: { columns: [] } }] }), (e) => e.status === 400);
  await assert.rejects(save("maker", { id: "x", layouts: [{ name: "A" }] }), (e) => e.status === 400);
  await assert.rejects(save("maker", { id: "", layouts: [] }), (e) => e.status === 400);
  assert.deepEqual(await read("maker"), before);
});
