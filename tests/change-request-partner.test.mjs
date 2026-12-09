import test from "node:test";
import assert from "node:assert/strict";
import { partnerOfCustomer } from "../server/integrations/sap/change-requests.mjs";

// The real service registry, read with a stand-in password: these tests never call SAP (the password is never in code).
process.env.SAP_DS4_100_NIIF_PASSWORD ||= "test-sap-password";

const deps = (row, others) => ({ getRequest: async () => row, readAll: async () => others });

test("the customer's own partner comes first", async () => {
  assert.equal(await partnerOfCustomer("CR1", deps({ BusinessPartner: "700000851", Email: "a@x" }, [{ BusinessPartner: "9" }])), "700000851");
});

test("a migrated row without one takes the partner of the same e-mail's other row", async () => {
  assert.equal(await partnerOfCustomer("CR97", deps({ BusinessPartner: "", Email: "C@x" }, [{ BusinessPartner: "700000800" }, { BusinessPartner: "700000800" }])), "700000800");
});

test("two different partners, or none, find nothing", async () => {
  assert.equal(await partnerOfCustomer("CR2", deps({ Email: "a@x" }, [{ BusinessPartner: "1" }, { BusinessPartner: "2" }])), "");
  assert.equal(await partnerOfCustomer("CR3", deps({ Email: "a@x" }, [])), "");
  assert.equal(await partnerOfCustomer("CR4", deps({ Email: "" }, [{ BusinessPartner: "1" }])), "");
});
