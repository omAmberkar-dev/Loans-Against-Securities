import test from "node:test";
import assert from "node:assert/strict";
import { CHANGE_REQUEST_LOCKED_FIELDS, isLockedForChange, lockedIn } from "../server/services/change-request-rules.mjs";
import { LOCKED_FIELDS } from "../server/services/portal-application-rules.mjs";

test("the key identifications and the address cannot be changed by a change request", () => {
  for (const k of ["pan", "gstin", "vendor_legal_name", "aadhaar_no", "cin", "udyam_number", "street", "region", "postal_code"]) assert.ok(isLockedForChange(k), k);
});

test("contact and bank details can be changed", () => {
  for (const k of ["email", "contact_no", "bank_account_no", "ifsc_code", "account_holder_name", "city", "demat_id"]) assert.ok(!isLockedForChange(k), k);
});

test("the change-request list is its own, separate from the onboarding locks", () => {
  assert.notEqual(CHANGE_REQUEST_LOCKED_FIELDS, LOCKED_FIELDS);
  assert.deepEqual(lockedIn(["email", "pan", "street"]), ["pan", "street"]);
});
