/*
 * The portal id of a business partner (human, 2026-12-03; portal-customer-id.mjs): PORTAL-<id> on the partner first, else the
 * RequestID of its one LasWebTP row. No SAP is called: the lookup is replaced for each case.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { portalIdOfPartner, setRequestIdLookup } from "../server/integrations/portal-customer-id.mjs";

/* Replaces the lookup for one case, counting its calls; returns the count reader. */
function withLookup(answer) {
  let calls = 0;
  const previous = setRequestIdLookup(async (bp) => {
    calls++;
    return answer(bp);
  });
  return { calls: () => calls, restore: () => setRequestIdLookup(previous) };
}

test("a partner with a PORTAL- external id: its id, and no LasWebTP read", async () => {
  const look = withLookup(() => ["CR99999999"]);
  try {
    assert.equal(await portalIdOfPartner({ partner: "700000552", externalId: "PORTAL-120" }), "120");
    assert.equal(look.calls(), 0);
  } finally {
    look.restore();
  }
});

test("a partner with no PORTAL- id and exactly one LasWebTP row: the RequestID, as a string", async () => {
  const look = withLookup((bp) => (bp === "700000815" ? ["CR00000107"] : []));
  try {
    const id = await portalIdOfPartner({ partner: "700000815", externalId: "CR00000107" });
    assert.equal(id, "CR00000107");
    assert.equal(typeof id, "string");
    assert.equal(look.calls(), 1);
  } finally {
    look.restore();
  }
});

test("two LasWebTP rows naming the partner: skipped (\"\"), not guessed", async () => {
  const look = withLookup(() => ["CR00000108", "CR00000109"]);
  try {
    assert.equal(await portalIdOfPartner({ partner: "700000816", externalId: "" }), "");
  } finally {
    look.restore();
  }
});

test("no LasWebTP row for the partner: skipped (\"\")", async () => {
  const look = withLookup(() => []);
  try {
    assert.equal(await portalIdOfPartner({ partner: "700000817", externalId: "" }), "");
  } finally {
    look.restore();
  }
});

test("a row with an empty RequestID does not count as a portal id", async () => {
  const look = withLookup(() => [""]);
  try {
    assert.equal(await portalIdOfPartner({ partner: "700000818", externalId: "" }), "");
  } finally {
    look.restore();
  }
});

test("a failed SAP read is skipped, logged, and never thrown", async () => {
  const look = withLookup(() => {
    throw new Error("SAP is down");
  });
  const logged = [];
  const real = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    assert.equal(await portalIdOfPartner({ partner: "700000819", externalId: "" }), "");
    assert.match(logged.join("\n"), /PORTAL_ID_LOOKUP_FAILED partner=700000819: SAP is down/);
  } finally {
    console.error = real;
    look.restore();
  }
});

test("no partner number: no lookup, skipped", async () => {
  const look = withLookup(() => ["CR00000107"]);
  try {
    assert.equal(await portalIdOfPartner({ partner: "", externalId: "" }), "");
    assert.equal(look.calls(), 0);
  } finally {
    look.restore();
  }
});
