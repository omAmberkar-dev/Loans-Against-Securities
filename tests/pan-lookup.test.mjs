import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { partnersWithPan } from "../server/integrations/sap/pan-lookup.mjs";

// The customer portal's PAN check (human, 2026-11-20): SAP's IN2 tax numbers, each partner with its external id.
test("partnersWithPan: the partners holding a PAN as IN2, each with its external id; none is []", async () => {
  const asked = [];
  const fake = await startFakeSap({
    sets: {
      A_BusinessPartnerTaxNumber: (url) => {
        asked.push(url.searchParams.get("$filter"));
        const held = url.searchParams.get("$filter").includes("'AAAPL1234C'");
        return { status: 200, body: { d: { results: held ? [{ BusinessPartner: "700000552" }, { BusinessPartner: "700000600" }] : [] } } };
      },
      A_BusinessPartner: () => ({
        status: 200,
        body: { d: { results: [{ BusinessPartner: "700000552", BusinessPartnerIDByExtSystem: "PORTAL-120" }, { BusinessPartner: "700000600", BusinessPartnerIDByExtSystem: "" }] } },
      }),
    },
  });
  try {
    const service = { ...fake.service, key: "pan-lookup-test" };
    assert.deepEqual(await partnersWithPan(" aaapl1234c ", service), [
      { partner: "700000552", externalId: "PORTAL-120" },
      { partner: "700000600", externalId: "" },
    ]);
    assert.equal(asked[0], "BPTaxType eq 'IN2' and BPTaxNumber eq 'AAAPL1234C'");
    assert.deepEqual(await partnersWithPan("BBBPL1234C", service), []);
    await assert.rejects(partnersWithPan("NOTAPAN", service), (e) => e.status === 400);
  } finally {
    await fake.close();
  }
});

test("partnersWithPan: SAP refusing is a 503, never a quiet 'not found'", async () => {
  const fake = await startFakeSap({ sets: { A_BusinessPartnerTaxNumber: { status: 500, body: { error: { message: { value: "boom" } } } } } });
  try {
    await assert.rejects(partnersWithPan("AAAPL1234C", { ...fake.service, key: "pan-lookup-fail" }), (e) => e.status === 503);
  } finally {
    await fake.close();
  }
});
