import test from "node:test";
import assert from "node:assert/strict";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { COUNTRIES, emptyRequest } from "../server/services/vendor-request-rules.mjs";
import { COUNTRY_NAMES, countryCode, countryName } from "../server/integrations/sap/countries.mjs";
import {
  DEMAT_COLUMNS,
  DEMAT_LIMITS,
  LIMITS,
  createRequest,
  emailTaken,
  filterFor,
  getRequest,
  limitsFromMetadata,
  listRequests,
  markApproved,
  resetLimits,
  rowToRequest,
  setCodes,
  setStatus,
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
  status: { Pending: "01", Approved: "02", Rejected: "03", Reversed: "04" },
};
const values = (over = {}) => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "Ops@Acme.example",
  vendorType: "Organization",
  registrationNumber: "U12345MH2014PTC12",
  cin: "U12345MH2014PTC123456",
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
    () => toRow(values({ accountHolderName: "A".repeat(201), registeredState: "Andaman and Nicobar Islands", registrationNumber: "U12345MH2014PTC1234567" }), { createdBy: "maker", id: "CR12345678" }),
    (e) =>
      /Account holder name is 201 characters; the SAP table holds 200/.test(e.message) &&
      /State is 27 characters; the SAP table holds 20/.test(e.message) &&
      /Company registration number is 22 characters; the SAP table holds 21/.test(e.message),
  );
  // What SAP widened on 2026-10-16 fits: a 21-character CIN-style registration number, a long account holder.
  const row = toRow(values({ accountHolderName: "Acme Industries Private Limited", registrationNumber: "U12345MH2014PTC123456" }), { createdBy: "maker", id: "CR12345678" });
  assert.deepEqual([row.CompRegno, row.AcName], ["U12345MH2014PTC123456", "Acme Industries Private Limited"]);
  assert.throws(() => toRow(values({ registeredCountry: "Atlantis" }), { createdBy: "maker", id: "CR12345678" }), /Country "Atlantis" has no SAP country key/);
  assert.throws(() => toRow(values({ vendorType: "Trust" }), { createdBy: "maker", id: "CR12345678" }), /Customer type "Trust" has no SAP code/);
  setCodes({ ...CONFIRMED, confirmed: false });
  assert.throws(() => toRow(values(), { createdBy: "maker", id: "CR12345678" }), /not confirmed yet/);
  setCodes(undefined);
});

test("the lengths are SAP's own, from its $metadata: a column widened in SAP applies without a code change", () => {
  setCodes(CONFIRMED);
  const xml = `<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema Namespace="com.sap.gateway.srvd_a2x.zfs_sd_lasweb.v0001">
    <EntityType Name="LasWebTPType"><Key><PropertyRef Name="RequestID"/></Key>
      <Property Name="RequestID" Type="Edm.String" Nullable="false" MaxLength="10"/>
      <Property Name="CompRegno" Type="Edm.String" MaxLength="30"/>
      <Property Name="AcName" Type="Edm.String" MaxLength="200"/>
      <Property Name="CreatedDate" Type="Edm.Date"/>
    </EntityType>
    <EntityContainer Name="Container"><EntitySet Name="LasWebTP" EntityType="com.sap.gateway.srvd_a2x.zfs_sd_lasweb.v0001.LasWebTPType"/></EntityContainer>
  </Schema></edmx:DataServices></edmx:Edmx>`;
  const limits = limitsFromMetadata(xml);
  assert.deepEqual(limits, { RequestID: 10, CompRegno: 30, AcName: 200 });
  assert.equal(limitsFromMetadata(xml, "Elsewhere"), null, "a set the metadata does not have");
  // SAP's 30 now counts, not the built-in 21; what the metadata leaves out keeps the built-in length.
  const long = "U12345MH2014PTC12345678901";
  assert.equal(toRow(values({ registrationNumber: long }), { createdBy: "maker", id: "CR12345678", limits }).CompRegno, long);
  assert.throws(() => toRow(values({ registrationNumber: long }), { createdBy: "maker", id: "CR12345678" }), /Company registration number is 26 characters; the SAP table holds 21/);
  assert.throws(
    () => toRow(values({ registeredState: "Andaman and Nicobar Islands" }), { createdBy: "maker", id: "CR12345678", limits }),
    /State is 27 characters; the SAP table holds 20/,
  );
  setCodes(undefined);
});

test("a column SAP widens is taken at once: Send request reads SAP's $metadata, not LAS's own table", async (t) => {
  const fake = await lasWeb(t);
  resetLimits();
  const long = "U12345MH2014PTC12345678901"; // 26 characters
  await assert.rejects(() => createRequest(fake.service, values({ registrationNumber: long }), "maker"), /Company registration number is 26 characters; the SAP table holds 21/);
  assert.equal(fake.state.posts.length, 0, "refused before SAP is asked to save it");
  // The SAP team widens CompRegno to 30: the next request takes it, no code change, no restart.
  fake.state.limits.CompRegno = 30;
  resetLimits(); // as the five minutes the lengths are kept for would
  const request = await createRequest(fake.service, values({ registrationNumber: long, pan: "AAAPL1234C" }), "maker");
  assert.equal(fake.state.posts.at(-1).CompRegno, long);
  assert.equal(request.values.registrationNumber, long);
  assert.ok(fake.state.metadataReads >= 2);
  resetLimits();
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

/* The Demat Account Details (human, 2026-10-16), columns of LasWebTP since 2026-10-19. */
const DEMAT = { dematId: " 12345678 ", dpId: "in300214", boId: "IN3002 1412345678", depository: "NSDL" };

test("Demat Account Details: written trimmed and in capitals, within length, and read back", async (t) => {
  const fake = await lasWeb(t);
  setCodes(CONFIRMED);
  const row = toRow(values(DEMAT), { createdBy: "maker", id: "CR12345678" });
  assert.deepEqual(
    [row.demat_id, row.dp_id, row.bo_id, row.depository],
    ["12345678", "IN300214", "IN30021412345678", "NSDL"],
  );
  for (const [column, max] of Object.entries(DEMAT_LIMITS)) assert.ok(row[column].length <= max, column);
  // Left blank, they are sent as empty strings, like the other optional fields.
  const blank = toRow(values(), { createdBy: "maker", id: "CR12345679" });
  assert.deepEqual(Object.values(DEMAT_COLUMNS).map((column) => blank[column]), ["", "", "", ""]);
  // Too long for the column: refused by name, never cut.
  assert.throws(() => toRow(values({ dematId: "1234567890ABCDEFG" }), { createdBy: "maker", id: "CR12345678" }), /Demat ID is 17 characters; the SAP table holds 16/);

  // Through SAP and back: the request the queue and the checker's record read carries them.
  const request = await createRequest(fake.service, values(DEMAT), "maker");
  assert.equal(fake.state.posts[0].bo_id, "IN30021412345678");
  assert.deepEqual(
    [request.values.dematId, request.values.dpId, request.values.boId, request.values.depository],
    ["12345678", "IN300214", "IN30021412345678", "NSDL"],
  );
});

test("status: the Pending code on create, the Approved code with the business partner, read back by code", async (t) => {
  const fake = await lasWeb(t);
  setCodes(CONFIRMED);
  const request = await createRequest(fake.service, values(), "maker");
  assert.equal(fake.state.posts[0].status, "01");
  assert.equal(request.status, "Pending");
  const approved = await markApproved(fake.service, request.id, { etag: request.etag, businessPartner: "700000667", approvedBy: "checker" });
  assert.equal(fake.state.patches[0].patch.status, "02");
  assert.equal(approved.status, "Approved");
  // A row written before the column existed has it blank: its business partner tells the status.
  assert.equal(rowToRequest({ RequestID: "1000000003", BusinessPartner: "700000669", status: "" }).status, "Approved");
  assert.equal(rowToRequest({ RequestID: "1000000006", BusinessPartner: "", status: "" }).status, "Pending");
  // No code configured: written blank.
  setCodes({ ...CONFIRMED, status: {} });
  assert.equal(toRow(values(), { createdBy: "maker", id: "CR12345678" }).status, "");
  setCodes(undefined);
});

test("status: Reject writes 03 and Reverse writes 04 with who and when; the row reads back by its code", async (t) => {
  const fake = await lasWeb(t);
  const pending = await createRequest(fake.service, values({ pan: "AAAAA1111A" }), "maker");
  const rejected = await setStatus(fake.service, pending.id, { etag: pending.etag, status: "Rejected", changedBy: "checker" });
  assert.deepEqual(fake.state.patches[0].patch.status, "03");
  assert.equal(fake.state.patches[0].ifMatch, pending.etag);
  assert.deepEqual([rejected.status, rejected.rejectedBy, rejected.approvedBy], ["Rejected", "checker", ""]);

  const other = await createRequest(fake.service, values({ pan: "BBBBB2222B" }), "maker");
  const approved = await markApproved(fake.service, other.id, { etag: other.etag, businessPartner: "700000667", approvedBy: "checker" });
  const reversed = await setStatus(fake.service, other.id, { etag: approved.etag, status: "Reversed", changedBy: "checker2" });
  assert.equal(fake.state.patches.at(-1).patch.status, "04");
  // A reversed request keeps the business partner SAP created for it.
  assert.deepEqual([reversed.status, reversed.reversedBy, reversed.sapCustomer], ["Reversed", "checker2", "700000667"]);
  assert.equal(rowToRequest(await getRequest(fake.service, other.id)).status, "Reversed");

  // Only Rejected and Reversed go through setStatus, and never without their code.
  await assert.rejects(() => setStatus(fake.service, other.id, { status: "Approved", changedBy: "checker" }), /cannot be set to "Approved"/);
  setCodes({ ...CONFIRMED, status: { Pending: "01", Approved: "02" } });
  await assert.rejects(() => setStatus(fake.service, other.id, { status: "Rejected", changedBy: "checker" }), (e) => e.status === 501 && /"Rejected" is not set/.test(e.message));
});

test("a rejected or reversed request does not hold its PAN: a fresh request may be sent", async (t) => {
  const fake = await lasWeb(t);
  const first = await createRequest(fake.service, values(), "maker");
  await assert.rejects(() => createRequest(fake.service, values(), "maker"), /already exists in SAP/);
  await setStatus(fake.service, first.id, { etag: first.etag, status: "Rejected", changedBy: "checker" });
  const second = await createRequest(fake.service, values(), "maker");
  assert.notEqual(second.id, first.id);
  assert.equal(second.status, "Pending");
});

test("an unconfirmed status write is settled by reading the row", async (t) => {
  const fake = await lasWeb(t, { hangPatch: true });
  const request = await createRequest(fake.service, values(), "maker");
  const rejected = await setStatus(fake.service, request.id, { etag: request.etag, status: "Rejected", changedBy: "checker" });
  assert.equal(rejected.status, "Rejected");
});

test("the same PAN again is refused before anything is written", async (t) => {
  const fake = await lasWeb(t);
  await createRequest(fake.service, values(), "maker");
  await assert.rejects(() => createRequest(fake.service, values(), "maker"), /already exists in SAP \(CR/);
  assert.equal(fake.state.posts.length, 1);
  assert.ok(await createRequest(fake.service, values({ pan: "ZYXWV9876Q", vendorEmail: "accounts@zyxwv.example" }), "maker"));
  assert.equal(fake.state.posts.length, 2);
});

test("the same email again is refused before anything is written, case and spaces aside", async (t) => {
  const fake = await lasWeb(t);
  const first = await createRequest(fake.service, values(), "maker");
  await assert.rejects(
    () => createRequest(fake.service, values({ pan: "ZYXWV9876Q", vendorEmail: " OPS@acme.EXAMPLE " }), "maker"),
    (e) => e.status === 400 && e.field === "vendorEmail" && e.message.includes(`email address already exists in SAP (${first.id})`),
  );
  assert.equal(fake.state.posts.length, 1);
  assert.ok(await createRequest(fake.service, values({ pan: "ZYXWV9876Q", vendorEmail: "accounts@zyxwv.example" }), "maker"));
  assert.equal(fake.state.posts.length, 2);
});

test("a rejected or reversed request does not hold its email: a fresh request may use it", async (t) => {
  const fake = await lasWeb(t);
  const first = await createRequest(fake.service, values(), "maker");
  await setStatus(fake.service, first.id, { etag: first.etag, status: "Rejected", changedBy: "checker" });
  const second = await createRequest(fake.service, values({ pan: "ZYXWV9876Q" }), "maker");
  assert.equal(second.status, "Pending");
  assert.equal(await emailTaken(fake.service, "ops@acme.example"), second.id);
  assert.equal(await emailTaken(fake.service, "ops@acme.example", second.id), "", "the request itself does not count");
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
  assert.ok(await createRequest(expired.service, values({ pan: "ZYXWV9876Q", vendorEmail: "accounts@zyxwv.example" }), "maker"));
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
  const b = await createRequest(fake.service, values({ pan: "BBBBB2222B", vendorLegalName: "Zenith Traders", vendorEmail: "ops@zenith.example" }), "maker");
  const page = await listRequests(fake.service, { top: 1 });
  assert.equal(page.count, 2);
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].RequestID, b.id, "newest first");
  assert.equal((await listRequests(fake.service, { top: 1, skip: 1 })).rows[0].RequestID, a.id);
  assert.deepEqual((await listRequests(fake.service, { where: filterFor({ pan: "bbbbb2222b" }) })).rows.map((r) => r.RequestID), [b.id]);
  assert.equal(filterFor({ status: "Pending", search: "zen" }), "BusinessPartner eq '' and (status eq '01' or status eq '') and (contains(ClientName,'ZEN') or contains(Pan,'ZEN') or contains(Gstin,'ZEN') or contains(Email,'ZEN') or contains(MobileNo,'ZEN') or contains(City,'ZEN'))");
  assert.equal(filterFor({ status: "Reversed" }), "status eq '04'");
  assert.equal(filterFor({ pan: "abcde1234f", open: true }), "status ne '03' and status ne '04' and Pan eq 'ABCDE1234F'");
  assert.equal(filterFor({ email: " Ops@Acme.Example ", open: true }), "status ne '03' and status ne '04' and Email eq 'ops@acme.example'");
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
