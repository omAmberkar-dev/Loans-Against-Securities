/*
 * Request customer account (human, 2026-10-28): the customer type is Individual or
 * Organization, and the CIN sits on the customer step right after the MSME status,
 * required unless the customer is a registered MSME.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { STEP_FIELDS, VENDOR_TYPES, cinApplies, emptyRequest, validateVendorRequest } from "../server/services/vendor-request-rules.mjs";
import { customerFromRequest } from "../server/integrations/sap/customer.mjs";

const CIN = "U12345MH2014PTC123456";

test("the customer type is Individual or Organization", () => {
  assert.deepEqual(VENDOR_TYPES, ["Individual", "Organization"]);
});

test("CIN is on the customer step, right after the MSME status", () => {
  assert.equal(STEP_FIELDS.findIndex((fields) => fields.includes("cin")), 0);
  assert.equal(STEP_FIELDS[0][STEP_FIELDS[0].indexOf("msmeStatus") + 1], "cin");
});

test("CIN is required unless the MSME status is Registered", () => {
  for (const msmeStatus of ["Not registered", "Not applicable"]) {
    assert.equal(validateVendorRequest({ ...emptyRequest(), msmeStatus }).cin, "CIN is required");
    assert.equal(validateVendorRequest({ ...emptyRequest(), msmeStatus, cin: "U123" }).cin, "Enter a valid 21-character CIN");
    assert.equal(validateVendorRequest({ ...emptyRequest(), msmeStatus, cin: CIN }).cin, undefined);
  }
  assert.equal(validateVendorRequest({ ...emptyRequest(), msmeStatus: "Registered" }).cin, undefined);
  assert.equal(cinApplies("Registered"), false);
});

test("a registered MSME's leftover CIN is not sent to SAP", () => {
  const cinOf = (msmeStatus) => customerFromRequest({ id: "CR1", values: { ...emptyRequest(), msmeStatus, cin: CIN } }).identifications[0].number;
  assert.equal(cinOf("Not registered"), CIN);
  assert.equal(cinOf("Registered"), "");
});
