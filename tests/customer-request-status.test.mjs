import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { CAPABILITIES, decideRequest, filterFor, markApproved, rowToRequest, toRow } from "../server/integrations/sap/customer-requests.mjs";

/*
 * Customer requests in SAP's LasWebTP with its status and remark (human, 2026-10-19): 01
 * Pending, 02 Approved, 03 Rejected, 04 Reversed (returned to the maker), the checker's remark
 * in `Remark` (renamed from `remark` by SAP, 2026-10-26). Against a fake gateway holding one row.
 */
const VALUES = {
  vendorLegalName: "Acme Infra Limited",
  vendorPhoneCode: "+91",
  vendorPhone: "9876543210",
  vendorEmail: "finance@acme.example",
  vendorType: "Organization",
  yearEstablished: "2010",
  currency: "INR",
  registrationNumber: "U12345MH2010PLC00001",
  cin: "U12345MH2014PTC123456",
  msmeStatus: "Not registered",
  registeredAddress1: "1 Marine Drive",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400001",
  registeredCountry: "India",
  pan: "ABCDE1234F",
  gstin: "",
  aadhaar: "",
  accountHolderName: "Acme Infra",
  bankName: "HDFC Bank",
  branchName: "Fort",
  accountNumber: "123456789012",
  ifsc: "HDFC0000001",
};

async function sap(row) {
  const db = { row };
  const fake = await startFakeSap({
    sets: { "LasWebTP('CR00000001')": () => ({ status: 200, body: { ...db.row, "@odata.etag": 'W/"r1"' } }) },
    respond: (payload, url, method) => {
      if (method === "PATCH") {
        Object.assign(db.row, payload);
        return { status: 200, body: db.row };
      }
      return { status: 201, body: payload };
    },
  });
  return { db, fake, service: { ...fake.service, key: `lasweb-${Math.random()}` } };
}

test("a new request is written pending (status 01, no remark); the screens are told reject, return and resubmit work", () => {
  const row = toRow(VALUES, { createdBy: "maker", id: "CR00000001" });
  assert.deepEqual([row.status, row.Remark], ["01", ""]);
  assert.deepEqual([CAPABILITIES.canReject, CAPABILITIES.canReturn, CAPABILITIES.canResubmit], [true, true, true]);
});

test("reading a row: SAP status 04 is reversible for a maker only before a business partner exists", () => {
  const row = { ...toRow(VALUES, { createdBy: "maker", id: "CR00000001" }), ChangedBy: "checker", ChangedDate: "2026-10-19", ChangedTime: "11:00:00" };
  assert.equal(rowToRequest(row).status, "Pending");
  // Rows from before the status field: blank reads pending.
  assert.equal(rowToRequest({ ...row, status: "" }).status, "Pending");
  const rejected = rowToRequest({ ...row, status: "03", Remark: "PAN DOES NOT MATCH THE NAME" });
  assert.deepEqual([rejected.status, rejected.rejectionReason, rejected.rejectedBy, rejected.rejectedAt], ["Rejected", "PAN DOES NOT MATCH THE NAME", "checker", "2026-10-19 11:00:00"]);
  const returned = rowToRequest({ ...row, status: "04", Remark: "Attach the cancelled cheque (Areas: Bank details)" });
  assert.deepEqual([returned.status, returned.returnRemarks, returned.returnedBy], ["Reversed", "Attach the cancelled cheque (Areas: Bank details)", "checker"]);
  const reversedApproval = rowToRequest({ ...row, status: "04", BusinessPartner: "700000607", Remark: "Approval withdrawn" });
  assert.deepEqual([reversedApproval.status, reversedApproval.sapCustomer, reversedApproval.returnRemarks], ["Reversed", "700000607", undefined]);
  assert.equal(rowToRequest({ ...row, status: "02", BusinessPartner: "700000607" }).status, "Approved");
  assert.equal(rowToRequest({ ...row, BusinessPartner: "700000607" }).status, "Approved");
});

test("the queue's filters by status", () => {
  assert.equal(filterFor({ status: "Pending" }), "BusinessPartner eq '' and (status eq '01' or status eq '')");
  assert.equal(filterFor({ status: "Rejected" }), "status eq '03'");
  assert.equal(filterFor({ status: "Reversed" }), "status eq '04'");
});

test("Return, Resubmit, Reject and approval write the status and remark to SAP's row with its ETag", async () => {
  const { db, fake, service } = await sap(toRow(VALUES, { createdBy: "maker", id: "CR00000001" }));
  try {
    // Return: 04 with the checker's remarks.
    let r = await decideRequest(service, "CR00000001", { etag: 'W/"r1"', code: "04", remark: "Attach the cancelled cheque (Areas: Bank details)", by: "checker" });
    const patch = fake.state.requests.at(-1);
    assert.deepEqual([patch.method, patch.payload.status, patch.payload.Remark, patch.payload.ChangedBy, patch.ifMatch], ["PATCH", "04", "Attach the cancelled cheque (Areas: Bank details)", "checker", 'W/"r1"']);
    assert.equal(r.status, "Reversed");
    // Resubmit: the corrected values, 01 again, the remark cleared; id, maker and creation kept.
    r = await decideRequest(service, "CR00000001", { etag: 'W/"r1"', code: "01", remark: "", by: "maker", values: { ...VALUES, branchName: "Nariman Point" } });
    const resub = fake.state.requests.at(-1).payload;
    assert.deepEqual([resub.status, resub.Remark, resub.Branch], ["01", "", "Nariman Point"]);
    assert.equal("RequestID" in resub || "CreatedBy" in resub || "BusinessPartner" in resub, false);
    assert.equal(r.status, "Pending");
    // Reject: 03 with the reason.
    r = await decideRequest(service, "CR00000001", { etag: 'W/"r1"', code: "03", remark: "PAN does not match the name", by: "checker" });
    assert.deepEqual([db.row.status, db.row.Remark, r.status, r.rejectionReason], ["03", "PAN does not match the name", "Rejected", "PAN does not match the name"]);
    // A remark longer than SAP's 255 characters is refused before SAP sees it.
    const sent = fake.state.requests.length;
    await assert.rejects(decideRequest(service, "CR00000001", { code: "03", remark: "x".repeat(256), by: "checker" }), /SAP's request table holds 255/);
    assert.equal(fake.state.requests.length, sent);
    // Approval: the business partner with status 02, the remark cleared.
    db.row.status = "01";
    r = await markApproved(service, "CR00000001", { etag: 'W/"r1"', businessPartner: "700000607", approvedBy: "checker" });
    assert.deepEqual([fake.state.requests.at(-1).payload.status, fake.state.requests.at(-1).payload.BusinessPartner, r.status], ["02", "700000607", "Approved"]);
  } finally {
    await fake.close();
  }
});
