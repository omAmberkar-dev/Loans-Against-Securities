import test from "node:test";
import assert from "node:assert/strict";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { COUNTRIES, emptyRequest } from "../server/services/vendor-request-rules.mjs";
import { COUNTRY_NAMES, countryCode, countryName } from "../server/integrations/sap/countries.mjs";
import {
  LIMITS,
  createRequest,
  filterFor,
  getRequest,
  listRequests,
  markApproved,
  rowToRequest,
  setCodes,
  toRow,
} from "../server/integrations/sap/customer-requests.mjs";

/*
 * The SAP table that stores Request customer account requests (LasWebTP of ZFS_SD_LASWEB), against a
 * fake of that service built from its $metadata. Checks the mapping to SAP's fields and their limits,
 * that a request exists only when SAP says so, that no failure or timeout makes a duplicate or a false
 * success, and that approval is the business partner number written onto the row. No real SAP is used.
 */
const CONFIRMED = {
  confirmed: true,
  customerType: { Individual: "1", Organization: "2" },
  msmeStatus: { Registered: "REG", "Not registered": "NRG", "Not applicable": "NA" },
  rm: { "Priya Nair": "1000000007" },
};
const values = (over = {}) => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "Ops@Acme.example",
  vendorType: "Organization",
  registrationNumber: "U12345MH2014PTC12",
  pan: "ABCDE1234F",
  gstin: "27ABCDE1234F1Z5",
  aadhaar: "2345 6789 0123",
  yearEstablished: "2014",
  assignedRm: "Priya Nair",
  registeredAddress1: "Plot 12, MIDC, Andheri East",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400093",
  accountHolderName: "Acme",
  bankName: "HDFC Bank",
  branchName: "Andheri East",
  accountNumber: "123456789012",
  ifsc: "hdfc0001234",
  accurateDeclaration: true,
  termsDeclaration: true,
  ...over,
});
let n = 0;
async function lasWeb(t, options) {
  setCodes(CONFIRMED);
  const fake = await startFakeLasWeb(options);
  fake.service.key = `lasWeb-test-${++n}`; // each fake has its own CSRF session
  t.after(async () => {
    await fake.close();
    setCodes(undefined);
  });
  return fake;
}

test("every country name of the form has SAP's country key, and back", () => {
  for (const name of COUNTRIES) assert.ok(countryCode(name), name);
  assert.equal(COUNTRY_NAMES.length, COUNTRIES.length);
  assert.equal(countryCode("India"), "IN");
  assert.equal(countryName("IN"), "India");
  assert.equal(countryName("ZZ"), "ZZ", "an unknown key is shown as it is");
});

test("the form's values become LasWebTP's own fields, each inside its SAP length", () => {
  setCodes(CONFIRMED);
  const row = toRow(values(), { createdBy: "maker", id: "CR12345678" });
  assert.equal(row.RequestID, "CR12345678");
  assert.equal(row.ClientName, "Acme Industries Private Limited");
  assert.equal(row.CustomerType, "2");
  assert.equal(row.MsmeStatus, "NRG");
  assert.equal(row.Country, "IN");
  assert.equal(row.MobileNo, "+919876543210");
  assert.equal(row.Email, "ops@acme.example");
  assert.equal(row.Aadhar, "234567890123");
  assert.equal(row.Ifsc, "HDFC0001234");
  assert.equal(row.Rm, "1000000007");
  assert.equal(row.BusinessPartner, "", "no partner until approval");
  assert.equal(row.CreatedBy, "maker");
  for (const [field, max] of Object.entries(LIMITS)) assert.ok(String(row[field]).length <= max, field);
  setCodes(undefined);
});

test("what SAP's fields cannot take is refused by name, all at once, and never cut", () => {
  setCodes(CONFIRMED);
  assert.throws(
    () => toRow(values({ accountHolderName: "Acme Industries Private Limited", registeredState: "Andaman and Nicobar Islands", registrationNumber: "U12345MH2014PTC123456" }), { createdBy: "maker", id: "CR12345678" }),
    (e) => /Account holder name is 31 characters; the SAP table holds 20/.test(e.message) && /State is 27 characters; the SAP table holds 20/.test(e.message) && /Company registration number is 21 characters/.test(e.message),
  );
  assert.throws(() => toRow(values({ registeredCountry: "Atlantis" }), { createdBy: "maker", id: "CR12345678" }), /Country "Atlantis" has no SAP country key/);
  assert.throws(() => toRow(values({ vendorType: "Trust" }), { createdBy: "maker", id: "CR12345678" }), /Customer type "Trust" has no SAP code/);
  setCodes({ ...CONFIRMED, confirmed: false });
  assert.throws(() => toRow(values(), { createdBy: "maker", id: "CR12345678" }), /not confirmed yet/);
  setCodes(undefined);
});

test("creating a request: one POST, SAP's row read back, the request exists in SAP and nowhere else", async (t) => {
  const fake = await lasWeb(t);
  const request = await createRequest(fake.service, values(), "maker");
  assert.equal(fake.state.posts.length, 1);
  assert.equal(request.id.length, 10);
  assert.match(request.id, /^CR[0-9A-F]{8}$/);
  assert.equal(request.status, "Pending");
  assert.equal(request.name, "Acme Industries Private Limited");
  assert.equal(request.values.registeredCountry, "India");
  assert.equal(request.values.vendorType, "Organization");
  assert.equal(request.values.assignedRm, "Priya Nair");
  assert.equal(request.createdBy, "maker");
  // It is fetched from SAP afterwards, with the same id.
  const again = rowToRequest(await getRequest(fake.service, request.id));
  assert.equal(again.id, request.id);
  assert.equal((await listRequests(fake.service)).count, 1);
});

test("the same PAN again is refused before anything is written", async (t) => {
  const fake = await lasWeb(t);
  await createRequest(fake.service, values(), "maker");
  await assert.rejects(() => createRequest(fake.service, values(), "maker"), /already exists in SAP \(CR/);
  assert.equal(fake.state.posts.length, 1);
  assert.ok(await createRequest(fake.service, values({ pan: "ZYXWV9876Q" }), "maker"));
  assert.equal(fake.state.posts.length, 2);
});

test("SAP refusing create says why, and nothing is kept: no false success", async (t) => {
  const noInsert = await lasWeb(t, { noInsert: true });
  await assert.rejects(() => createRequest(noInsert.service, values(), "maker"), (e) => e.status === 501 && /does not allow this operation.*behavior definition/s.test(e.message));
  assert.equal(noInsert.state.rows.length, 0);
  const refused = await lasWeb(t, { failPost: "Property 'Pan' has invalid value" });
  await assert.rejects(() => createRequest(refused.service, values(), "maker"), /could not save the request \(HTTP 400\).*Property 'Pan'/s);
  const expired = await lasWeb(t);
  await createRequest(expired.service, values(), "maker");
  expired.state.token = "rotated-by-sap"; // the session token LAS holds is now stale
  // SAP answers 403; the shared client fetches a new token and retries once, so the write still lands.
  assert.ok(await createRequest(expired.service, values({ pan: "ZYXWV9876Q" }), "maker"));
  assert.equal(expired.state.rows.length, 2);
});

test("a POST that SAP committed but never answered is found by asking SAP, not sent again", async (t) => {
  const fake = await lasWeb(t, { hangPost: true });
  const request = await createRequest(fake.service, values(), "maker");
  assert.equal(fake.state.posts.length, 1, "one POST only");
  assert.equal(request.status, "Pending");
  assert.equal((await listRequests(fake.service)).count, 1);
});

test("an outage is an error with a reason; the request is not saved anywhere", async (t) => {
  const fake = await lasWeb(t);
  const service = { ...fake.service, key: `lasWeb-down-${++n}`, base: "http://127.0.0.1:9" };
  await assert.rejects(() => createRequest(service, values(), "maker"), (e) => e.status === 503 && /SAP could not be reached/.test(e.message));
  assert.equal(fake.state.rows.length, 0);
  const reads = await lasWeb(t, { failReads: true });
  await assert.rejects(() => listRequests(reads.service), /could not read the customer requests \(HTTP 500\)/);
});

test("rows come back newest first, counted, paged and filtered by SAP", async (t) => {
  const fake = await lasWeb(t);
  const a = await createRequest(fake.service, values({ pan: "AAAAA1111A" }), "maker");
  const b = await createRequest(fake.service, values({ pan: "BBBBB2222B", vendorLegalName: "Zenith Traders" }), "maker");
  const page = await listRequests(fake.service, { top: 1 });
  assert.equal(page.count, 2);
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].RequestID, b.id, "newest first");
  assert.equal((await listRequests(fake.service, { top: 1, skip: 1 })).rows[0].RequestID, a.id);
  assert.deepEqual((await listRequests(fake.service, { where: filterFor({ pan: "bbbbb2222b" }) })).rows.map((r) => r.RequestID), [b.id]);
  assert.equal(filterFor({ status: "Pending", search: "zen" }), "BusinessPartner eq '' and (contains(ClientName,'ZEN') or contains(Pan,'ZEN') or contains(Gstin,'ZEN') or contains(Email,'ZEN') or contains(MobileNo,'ZEN') or contains(City,'ZEN'))");
});

test("approval is the business partner number on the row: PATCH with the ETag, then read back", async (t) => {
  const fake = await lasWeb(t);
  const request = await createRequest(fake.service, values(), "maker");
  const approved = await markApproved(fake.service, request.id, { etag: request.etag, businessPartner: "700000667", approvedBy: "checker" });
  assert.equal(fake.state.patches.length, 1);
  assert.equal(fake.state.patches[0].ifMatch, request.etag);
  assert.equal(approved.status, "Approved");
  assert.equal(approved.sapCustomer, "700000667");
  assert.equal(approved.approvedBy, "checker");
  assert.equal(approved.id, request.id, "the request id is not replaced by the SAP number");
  assert.equal(rowToRequest(await getRequest(fake.service, request.id)).status, "Approved");
});

test("an approval write SAP cannot confirm is settled by reading the row, and a failure names the partner", async (t) => {
  // Committed, then silent: the row shows the number, so it is a success.
  const silent = await lasWeb(t, { hangPatch: true });
  const r1 = await createRequest(silent.service, values(), "maker");
  const ok = await markApproved(silent.service, r1.id, { etag: r1.etag, businessPartner: "700000668", approvedBy: "checker" });
  assert.equal(ok.sapCustomer, "700000668");
  // The row changed since it was read: SAP says 412 and LAS does not overwrite it.
  const stale = await lasWeb(t);
  const r2 = await createRequest(stale.service, values(), "maker");
  stale.state.rows[0].__v = 9;
  await assert.rejects(() => markApproved(stale.service, r2.id, { etag: r2.etag, businessPartner: "700000669", approvedBy: "checker" }), /created customer 700000669 but its number could not be saved.*Approve again.*reuse 700000669/s);
  assert.equal(stale.state.rows[0].BusinessPartner, "");
  // Update not enabled in SAP: the same, naming the partner so it is never lost.
  const readOnly = await lasWeb(t, { noUpdate: true });
  const r3 = await createRequest(readOnly.service, values(), "maker");
  await assert.rejects(() => markApproved(readOnly.service, r3.id, { etag: r3.etag, businessPartner: "700000670", approvedBy: "checker" }), (e) => /created customer 700000670/.test(e.message) && /behavior definition/.test(e.message));
  // A number longer than the column is refused before SAP is asked.
  await assert.rejects(() => markApproved(readOnly.service, r3.id, { etag: r3.etag, businessPartner: "12345678901", approvedBy: "checker" }), /longer than the 10 characters/);
});
