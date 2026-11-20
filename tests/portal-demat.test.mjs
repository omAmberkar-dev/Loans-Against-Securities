import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakePortal, recorder } from "./helpers/fake-portal.mjs";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The Demat Account Details of a Customer Onboarding portal application, end to end (human,
 * 2026-11-16): the four fields the customer enters on the portal (demat_id, dp_id, bo_id,
 * depository, served by las_integration.py) are read by the LAS maker and checker, and after the
 * maker's Submit for Approval and the checker's Approve they are on the customer's T009 row
 * (LasWebTP demat_id, dp_id, bo_id, depository) exactly as entered, and read back as the customer
 * request the onboarding screens show. A customer T009 already holds keeps its own Demat details:
 * a blank from the portal never empties them, a missing one is filled, and a different account is
 * not merged into it but reported. Stand-ins only: the fake portal, a fake SAP gateway for the
 * business partner and the fake LasWebTP service.
 */
process.env.PORTAL_DOCUMENT_STORE = mkdtempSync(path.join(tmpdir(), "las-portal-held-")); // never data/ in tests
const KEY = "demat-test-key";
const MAKER = { username: "maker", role: "maker" };
const CHECKER = { username: "checker", role: "checker" };

/* A Registered MSME Organization with no CIN (the 2026-11-16 rule: only its Udyam number). */
const details = (demat) => ({
  vendor_legal_name: "Kestrel Holdings Private Limited",
  vendor_type: "Organization",
  msme_status: "Registered",
  udyam_number: "UDYAM-MH-12-1234567",
  cin: null,
  pan: "AAKCK1234Q",
  gstin: "",
  email: "kestrel@example.com",
  contact_no: "9876543210",
  street: "4 Nariman Point",
  city: "Mumbai",
  region: "Maharashtra",
  postal_code: "400021",
  year_established: "2011",
  // The bank details the LAS maker completes before approval (portal-application-rules.mjs).
  account_holder_name: "Kestrel Holdings Private Limited",
  bank_name: "HDFC Bank",
  branch_name: "Mumbai",
  bank_account_no: "50100123456789",
  ifsc_code: "HDFC0001234",
  ...demat,
});
const DEMAT = { demat_id: "0012345678", dp_id: "12081600", bo_id: "1208160000123456", depository: "CDSL" };

/* The portal's applications by id: { status, details }; Pending → 01 (maker submit) → active (checker approve). */
const apps = new Map();
const portal = await startFakePortal({
  key: KEY,
  answer: (req, url, body) => {
    const m = url.pathname.match(/^\/las\/applications\/(\d+)(\/actions)?$/);
    const app = m && apps.get(Number(m[1]));
    if (!app) return undefined;
    const queue = { Pending: "maker", "01": "checker" }[app.status] || null;
    if (req.method === "GET" && !m[2])
      return [200, { id: Number(m[1]), legal_name: app.details.vendor_legal_name, status: app.status, queue, submission_round: 1, details: app.details, documents: [] }];
    if (req.method === "POST" && m[2]) {
      const next = { "maker:submit": "01", "checker:approve": "active" }[`${body.role}:${body.action}`];
      if (!next || queue !== body.role) return [409, { error: `Not with the ${body.role}.` }];
      app.status = next;
      return [200, { id: Number(m[1]), status: next }];
    }
    return undefined;
  },
});
const sap = await startFakeSap();
const lasWeb = await startFakeLasWeb();
/* The bank master (zfs_sd_bankmaster): every IFSC's bank key is there, so no key is created. */
const bankSap = await startFakeSap({
  sets: new Proxy({}, { get: (_, name) => (String(name).startsWith("BankMaster(") ? () => ({ status: 200, body: { BankInternalID: "key" } }) : undefined) }),
});
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-demat-"));
const entry = (base) => ({ kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base });
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: { bp: entry(sap.base), bpSiAuth: entry(sap.base), lasWeb: entry(lasWeb.base), bankMaster: entry(bankSap.base) },
  }),
);
process.env.PORTAL_API_URL = portal.url;
process.env.PORTAL_LAS_KEY = KEY;
const controller = await import("../server/controllers/portal.controller.mjs");
const { sapState } = await import("../server/controllers/customer-request-sap.controller.mjs");
const { recordInT009 } = await import("../server/integrations/portal-customer.mjs");
test.after(async () => {
  await portal.close();
  await sap.close();
  await lasWeb.close();
  await bankSap.close();
});

const read = async (user, id) => {
  const res = recorder();
  await controller.getPortalApplication({ res, url: new URL(`http://las/x?id=${id}`), user });
  return res.json();
};
const act = async (user, body) => {
  const res = recorder();
  await controller.postPortalAction({ req: Readable.from([Buffer.from(JSON.stringify(body))]), res, user });
  return res.json();
};
const columns = (row) => [row.demat_id, row.dp_id, row.bo_id, row.depository];
/* A T009 row the fake LasWebTP already holds for partner `bp` (as an earlier approval left it). */
const seedRow = (requestId, bp, demat) =>
  lasWeb.state.rows.push({ RequestID: requestId, BusinessPartner: bp, ClientName: "Kestrel", Pan: "AAKCK1234Q", status: "02", ...demat, __v: 1 });
/* SAP already has the application's partner, so the Approve adopts it and finds its T009 row. */
const adoptable = (appId, bp) => sap.state.existing.push({ BusinessPartner: bp, BusinessPartnerIDByExtSystem: `PORTAL-${appId}` });

test("the four Demat fields reach the LAS customer record after the maker's submit and the checker's approval", async () => {
  apps.set(21, { status: "Pending", details: details(DEMAT) });
  // The maker reads them, and submits; the checker reads them too.
  assert.deepEqual(columns((await read(MAKER, 21)).details), columns(DEMAT));
  assert.equal((await act(MAKER, { id: 21, role: "maker", action: "submit" })).status, "01");
  assert.deepEqual(columns((await read(CHECKER, 21)).details), columns(DEMAT));

  const approved = await act(CHECKER, { id: 21, role: "checker", action: "approve" });
  assert.equal(approved.status, "active");
  assert.equal(approved.adopted, false);
  assert.deepEqual(approved.dematConflicts, []);
  // The new T009 row holds them exactly as entered (the leading zeros kept), approved with the partner.
  const row = lasWeb.state.rows.find((r) => r.RequestID === approved.t009RequestId);
  assert.equal(row.BusinessPartner, approved.sapCustomer);
  assert.deepEqual(columns(row), columns(DEMAT));
  // A Registered MSME: its Udyam number is kept, and no CIN was asked for.
  assert.equal(row.UdyamRegNo, "UDYAM-MH-12-1234567");
  // The onboarding screens read the row back with the four values (GET /api/state's customerRequests).
  const { customerRequests } = await sapState();
  const request = customerRequests.find((r) => r.id === approved.t009RequestId);
  assert.deepEqual([request.values.dematId, request.values.dpId, request.values.boId, request.values.depository], columns(DEMAT));
});

test("an existing LAS customer's Demat details are not overwritten by blanks from the portal", async () => {
  const kept = { demat_id: "IN30021412345678", dp_id: "IN300214", bo_id: "IN30021412345678", depository: "NSDL" };
  seedRow("1000000501", "300000501", kept);
  adoptable(22, "300000501");
  const blank = details({ demat_id: "", dp_id: null, bo_id: "", depository: "" });
  // The Demat details are required before approval (2026-11-18): the blanks are refused, and nothing is written to SAP.
  apps.set(22, { status: "01", details: blank });
  const patches = lasWeb.state.patches.length;
  await assert.rejects(act(CHECKER, { id: 22, role: "checker", action: "approve" }), (e) => e.status === 400 && /Demat ID/.test(e.message));
  assert.equal(lasWeb.state.patches.length, patches, "nothing written to the row");
  // Where the SAP row already exists, the blanks still never overwrite it (the T009 write itself).
  const result = await recordInT009({ id: 22, legal_name: "Kestrel Holdings Private Limited", details: blank }, "300000501", "checker");
  assert.equal(result.requestId, "1000000501");
  assert.equal(lasWeb.state.patches.length, patches, "nothing written to the row");
  assert.deepEqual(columns(lasWeb.state.rows.find((r) => r.RequestID === "1000000501")), columns(kept));
});

test("only the Demat details T009 is missing are filled; a different account is kept and reported, not merged", async () => {
  // Same Demat ID, the rest missing in T009: the rest is filled, the Demat ID is not rewritten.
  seedRow("1000000502", "300000502", { demat_id: DEMAT.demat_id, dp_id: "", bo_id: "", depository: "" });
  adoptable(23, "300000502");
  apps.set(23, { status: "01", details: details(DEMAT) });
  const filled = await act(CHECKER, { id: 23, role: "checker", action: "approve" });
  assert.deepEqual(filled.dematConflicts, []);
  assert.deepEqual(columns(lasWeb.state.rows.find((r) => r.RequestID === "1000000502")), columns(DEMAT));
  assert.deepEqual(Object.keys(lasWeb.state.patches.at(-1).patch).filter((k) => !/^Changed/.test(k)).sort(), ["bo_id", "depository", "dp_id"]);

  // T009 holds another account (an NSDL Demat ID, no DP or BO ID): nothing of the portal's CDSL
  // account is joined to it, and the approval says which values differ.
  const other = { demat_id: "IN30021499999999", dp_id: "", bo_id: "", depository: "NSDL" };
  seedRow("1000000503", "300000503", other);
  adoptable(24, "300000503");
  apps.set(24, { status: "01", details: details(DEMAT) });
  const patches = lasWeb.state.patches.length;
  const kept = await act(CHECKER, { id: 24, role: "checker", action: "approve" });
  assert.equal(kept.status, "active", "the approval still goes through");
  assert.deepEqual(kept.dematConflicts, ["Demat ID", "Depository"]);
  assert.equal(lasWeb.state.patches.length, patches, "nothing written to the row");
  assert.deepEqual(columns(lasWeb.state.rows.find((r) => r.RequestID === "1000000503")), columns(other));

  // Only a different spelling of the same value (lower case, a space) is not a conflict.
  seedRow("1000000504", "300000504", { ...DEMAT, dp_id: "" });
  adoptable(25, "300000504");
  apps.set(25, { status: "01", details: details({ ...DEMAT, depository: "cdsl", bo_id: "1208 1600 0012 3456" }) });
  const same = await act(CHECKER, { id: 25, role: "checker", action: "approve" });
  assert.deepEqual(same.dematConflicts, []);
  assert.deepEqual(columns(lasWeb.state.rows.find((r) => r.RequestID === "1000000504")), columns(DEMAT));
});
