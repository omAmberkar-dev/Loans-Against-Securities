import test from "node:test";
import assert from "node:assert/strict";
import { fieldOfError } from "../src/utils/fieldFocus.js";
import { sapLoginMessage, unreachableReason } from "../server/integrations/sap/client.mjs";

/* Errors that say what is wrong and where (human, 2026-10-19). */
const FIELDS = [
  { name: "interestCategory", label: "Interest category" },
  { name: "collateralLines", label: "Collateral" },
  { name: "collateralValue", label: "Collateral value" },
  { name: "hTerms", type: "heading" },
];

test("a server message is matched to its field: the one the server named, else the label it mentions, the longest first", () => {
  assert.equal(fieldOfError({ message: "Select an interest category." }, FIELDS), "interestCategory");
  assert.equal(fieldOfError({ message: "Collateral line 1: select a collateral type." }, FIELDS), "collateralLines");
  assert.equal(fieldOfError({ message: "Collateral value must be above 0." }, FIELDS), "collateralValue");
  assert.equal(fieldOfError({ message: "Anything", field: "interestCategory" }, FIELDS), "interestCategory");
  assert.equal(fieldOfError({ message: "SAP did not answer." }, FIELDS), "");
});

test("a dropped VPN and a wrong SAP password are named as such", () => {
  assert.match(unreachableReason({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND host" }), /^VPN not connected/);
  assert.match(unreachableReason({ code: "ECONNREFUSED", message: "connect" }), /^VPN not connected/);
  const login = sapLoginMessage({ user: "FS_DEV", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" });
  assert.match(login, /^SAP login failed: SAP rejected the password for SAP user FS_DEV.*SAP_DS4_100_NIIF_PASSWORD in \.env/);
});
