/*
 * Request customer account (human, 2026-10-28): the customer type is Individual or
 * Organization, and the CIN sits on the customer step right after the MSME status,
 * required unless the customer is a registered MSME.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { STEP_FIELDS, VENDOR_TYPES, cinApplies, emptyRequest, udyamApplies, validateVendorRequest } from "../server/services/vendor-request-rules.mjs";
import { customerFromRequest } from "../server/integrations/sap/customer.mjs";
import { toRow } from "../server/integrations/sap/customer-requests.mjs";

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

/* 2026-11-16: the MSME status alone decides, for every customer type (it replaces the 2026-11-15
   rule that an Organization always gives its CIN), as the portal does. */
const UDYAM = "UDYAM-MH-12-1234567";
test("Registered gives only the Udyam number, any other MSME status only the CIN, for every customer type", () => {
  for (const vendorType of ["Individual", "Organization", ""]) {
    const errors = (values) => validateVendorRequest({ ...emptyRequest(), vendorType, ...values });
    // Registered: the Udyam number is required, the CIN is not asked for, a leftover one not even checked.
    assert.equal(errors({ msmeStatus: "Registered" }).udyamNumber, "Udyam registration number is required", vendorType);
    assert.equal(errors({ msmeStatus: "Registered" }).cin, undefined, vendorType);
    assert.equal(errors({ msmeStatus: "Registered", cin: "U123" }).cin, undefined, vendorType);
    assert.equal(errors({ msmeStatus: "Registered", udyamNumber: UDYAM }).udyamNumber, undefined, vendorType);
    assert.equal(cinApplies("Registered", vendorType), false);
    assert.equal(udyamApplies("Registered"), true);
    for (const msmeStatus of ["Not registered", "Not applicable"]) {
      // Not registered / Not applicable: the CIN is required (21 letters or digits), the Udyam number is not.
      assert.equal(errors({ msmeStatus }).cin, "CIN is required", `${vendorType} ${msmeStatus}`);
      assert.equal(errors({ msmeStatus, cin: "U12345MH2014PTC12345" }).cin, "Enter a valid 21-character CIN");
      assert.equal(errors({ msmeStatus, cin: "U12345MH2014PTC12345-" }).cin, "Enter a valid 21-character CIN");
      assert.equal(errors({ msmeStatus, cin: CIN }).cin, undefined);
      assert.equal(errors({ msmeStatus }).udyamNumber, undefined);
      assert.equal(cinApplies(msmeStatus, vendorType), true);
      assert.equal(udyamApplies(msmeStatus), false);
    }
  }
});

test("a leftover Udyam number of a customer that is not a registered MSME is not sent to SAP", () => {
  const values = (msmeStatus) => ({ ...emptyRequest(), vendorType: "Organization", msmeStatus, cin: CIN, udyamNumber: UDYAM });
  const ids = (msmeStatus) => customerFromRequest({ id: "CR1", values: values(msmeStatus) }).identifications.map((i) => i.number);
  // [CIN, registration number, Aadhaar, Udyam number]
  assert.deepEqual([ids("Registered")[0], ids("Registered")[3]], ["", UDYAM]);
  assert.deepEqual([ids("Not applicable")[0], ids("Not applicable")[3]], [CIN, ""]);
  // Nor written to the customer request row in T009 (UdyamRegNo).
  const row = (msmeStatus) =>
    toRow({ ...values(msmeStatus), vendorLegalName: "Acme", registeredCountry: "India", currency: "INR" }, { createdBy: "maker", id: "CR00000001" });
  assert.equal(row("Registered").UdyamRegNo, UDYAM);
  assert.equal(row("Not registered").UdyamRegNo, "");
});
