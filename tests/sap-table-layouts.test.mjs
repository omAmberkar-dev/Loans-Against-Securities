import test from "node:test";
import assert from "node:assert/strict";
import { hashOf, readStandard, readUserTables, saveStandard, saveUserTable } from "../server/integrations/sap/table-layouts.mjs";

/*
 * Table layouts in SAP (integrations/sap/table-layouts.mjs, ZFS_SD_LASPREF: T076 header, T077 items, T078 prefs) against an in-memory
 * fake of the three entity sets: a save reads back as the file store gave it, a second save updates in place and deletes the items it
 * no longer has, users do not see each other's layouts, the standard layout round-trips under username "*", and SAP's refusals become
 * clear errors (503 when SAP cannot be reached). No SAP is called.
 */
const service = { key: "lasPref" };
const KEYS = { LasTableLayout: ["username", "table_id_hash"], LasTableLayoutItem: ["username", "table_id_hash", "item_no"], LasUserPref: ["username", "pref_key"] };

function fakeSap({ fail } = {}) {
  const sets = { LasTableLayout: new Map(), LasTableLayoutItem: new Map(), LasUserPref: new Map() };
  const calls = [];
  const keyOf = (set, row) => KEYS[set].map((k) => row[k]).join("|");
  const parsePath = (path) => {
    const m = path.match(/^(\w+)\((.*)\)$/);
    if (!m) return { set: path };
    const vals = Object.fromEntries([...m[2].matchAll(/(\w+)='((?:[^']|'')*)'/g)].map(([, k, v]) => [k, v.replace(/''/g, "'")]));
    return { set: m[1], key: keyOf(m[1], vals) };
  };
  let etag = 0;
  const request = async (_svc, method, path, _query, body, headers) => {
    calls.push({ method, path, body, headers });
    if (fail?.(method, path)) return fail(method, path);
    const { set, key } = parsePath(path);
    const table = sets[set];
    if (method === "GET") return table.has(key) ? { status: 200, body: table.get(key) } : { status: 404, body: {} };
    if (method === "POST") {
      const k = keyOf(set, body);
      if (table.has(k)) return { status: 409, body: { error: { message: "exists" } } };
      table.set(k, { ...body, "@odata.etag": `W/"${++etag}"` });
      return { status: 201, body: table.get(k) };
    }
    if (method === "PATCH") {
      if (!table.has(key)) return { status: 404, body: {} };
      table.set(key, { ...table.get(key), ...body, "@odata.etag": `W/"${++etag}"` });
      return { status: 200, body: table.get(key) };
    }
    if (method === "DELETE") return table.delete(key) ? { status: 204, body: {} } : { status: 404, body: {} };
    return { status: 400, body: {} };
  };
  // readAll with the module's $filter: "username eq 'x'" and optionally "and table_id_hash eq 'h'".
  const readAll = async (_svc, set, query) => {
    const expr = decodeURIComponent(String(query).replace(/^\$filter=/, ""));
    const conds = [...expr.matchAll(/(\w+) eq '((?:[^']|'')*)'/g)].map(([, k, v]) => [k, v.replace(/''/g, "'")]);
    return [...sets[set].values()].filter((r) => conds.every(([k, v]) => r[k] === v));
  };
  return { sets, calls, deps: { request, readAll, now: () => "2026-12-02T10:00:00.000Z" } };
}

const layout = (name, cols, extra = {}) => ({ name, description: `${name} view`, isDefault: false, layout: { columns: cols }, changedOn: "2026-12-01T09:00:00Z", ...extra });

test("the table id is kept as a 64-character SHA-256 hash in the key, and the raw id in table_id", () => {
  assert.equal(hashOf("sanctions-all").length, 64);
  assert.match(hashOf("sanctions-all"), /^[0-9a-f]{64}$/);
  assert.equal(hashOf("a"), hashOf("a"));
  assert.notEqual(hashOf("a"), hashOf("b"));
});

test("the hash of a table id is unchanged by the move to the browser-safe SHA-256 (existing T076 keys still match)", () => {
  // The value node:crypto's createHash gave before the change.
  assert.equal(hashOf("sanctions-all"), "c1fb447d4f04604c752dd822ba8b2586765348f7c1f5b1a0caf40c92ee0a15c6");
});

test("a saved table reads back in the file store's shape", async () => {
  const sap = fakeSap();
  await saveUserTable(service, "maker", "sanctions-all", [layout("Mine", [{ key: "id" }], { isDefault: true }), layout("Short", [{ key: "name" }])], "Mine", sap.deps);
  const tables = await readUserTables(service, "maker", sap.deps);
  assert.deepEqual(Object.keys(tables), ["sanctions-all"]);
  assert.equal(tables["sanctions-all"].selected, "Mine");
  assert.deepEqual(tables["sanctions-all"].layouts.map((l) => [l.name, l.isDefault, l.layout.columns[0].key]), [
    ["Mine", true, "id"],
    ["Short", false, "name"],
  ]);
  const head = [...sap.sets.LasTableLayout.values()][0];
  assert.equal(head.table_id, "sanctions-all");
  assert.equal(head.table_id_hash, hashOf("sanctions-all"));
  assert.deepEqual([...sap.sets.LasTableLayoutItem.values()].map((r) => r.item_no), ["001", "002"]);
});

test("saving again updates in place with the row's ETag and deletes the items no longer there", async () => {
  const sap = fakeSap();
  await saveUserTable(service, "maker", "t1", [layout("A", [{ key: "a" }]), layout("B", [{ key: "b" }]), layout("C", [{ key: "c" }])], "A", sap.deps);
  sap.calls.length = 0;
  await saveUserTable(service, "maker", "t1", [layout("A2", [{ key: "a" }])], "A2", sap.deps);
  const tables = await readUserTables(service, "maker", sap.deps);
  assert.deepEqual(tables.t1.layouts.map((l) => l.name), ["A2"]);
  assert.equal(tables.t1.selected, "A2");
  assert.equal(sap.sets.LasTableLayoutItem.size, 1);
  const patches = sap.calls.filter((c) => c.method === "PATCH");
  assert.ok(patches.length >= 2 && patches.every((c) => /^W\/"\d+"$/.test(c.headers["If-Match"])), "PATCH sends the ETag read");
  assert.equal(sap.calls.filter((c) => c.method === "DELETE").length, 2);
  assert.equal(sap.calls.filter((c) => c.method === "POST").length, 0, "nothing is created twice");
});

test("each user sees only their own layouts", async () => {
  const sap = fakeSap();
  await saveUserTable(service, "maker", "t1", [layout("M", [{ key: "a" }])], "M", sap.deps);
  await saveUserTable(service, "checker", "t1", [layout("C", [{ key: "a" }])], "C", sap.deps);
  assert.deepEqual((await readUserTables(service, "maker", sap.deps)).t1.layouts.map((l) => l.name), ["M"]);
  assert.deepEqual((await readUserTables(service, "checker", sap.deps)).t1.layouts.map((l) => l.name), ["C"]);
  assert.deepEqual(await readUserTables(service, "admin", sap.deps), {});
});

test("a username longer than SAP's 12 characters is refused, not cut", async () => {
  const sap = fakeSap();
  await assert.rejects(() => saveUserTable(service, "a-very-long-username", "t1", [], "", sap.deps), /longer than SAP's 12 characters/);
  assert.equal(sap.calls.length, 0);
});

test("an item whose layout_json cannot be read is skipped, not shown broken", async () => {
  const sap = fakeSap();
  await saveUserTable(service, "maker", "t1", [layout("Good", [{ key: "a" }])], "Good", sap.deps);
  const h = hashOf("t1");
  sap.sets.LasTableLayoutItem.set(`maker|${h}|002`, { username: "maker", table_id_hash: h, item_no: "002", name: "Bad", layout_json: "{not json" });
  assert.deepEqual((await readUserTables(service, "maker", sap.deps)).t1.layouts.map((l) => l.name), ["Good"]);
});

test("the standard layout round-trips under username '*'", async () => {
  const sap = fakeSap();
  assert.equal(await readStandard(service, sap.deps), null);
  await saveStandard(service, { density: "compact", unit: "lakhs", pageSize: 25, changedBy: "admin", changedOn: "2026-12-02T10:00:00.000Z" }, sap.deps);
  assert.deepEqual(await readStandard(service, sap.deps), { density: "compact", unit: "lakhs", pageSize: 25, changedBy: "admin", changedOn: "2026-12-02T10:00:00.000Z" });
  assert.ok([...sap.sets.LasUserPref.values()].every((r) => r.username === "*"));
  await saveStandard(service, { density: "comfortable", unit: "lakhs", pageSize: 50, changedBy: "admin", changedOn: "2026-12-02T11:00:00.000Z" }, sap.deps);
  const std = await readStandard(service, sap.deps);
  assert.equal(std.density, "comfortable");
  assert.equal(std.pageSize, 50);
  assert.equal(sap.sets.LasUserPref.size, 4, "updated in place, no duplicates");
});

test("SAP's refusal is a clear error; SAP unreachable is a 503", async () => {
  const refused = fakeSap({ fail: (m) => (m === "POST" ? { status: 400, body: { error: { message: "Value too long" } } } : null) });
  await assert.rejects(() => saveUserTable(service, "maker", "t1", [layout("A", [{ key: "a" }])], "A", refused.deps), (e) => /SAP refused the table layouts of t1: Value too long/.test(e.message) && e.status === 502);
  const down = fakeSap({ fail: () => ({ status: 502, body: { error: { message: "relay down" } } }) });
  await assert.rejects(() => saveUserTable(service, "maker", "t1", [], "", down.deps), (e) => /could not be reached/.test(e.message) && e.status === 503);
});
