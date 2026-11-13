/*
 * Live check of every Reject with its remark (human, 2026-10-19: "do 1 test for each
 * rejection, that too must reflect in SAP"). Starts the LAS server on a spare port against
 * the real SAP, creates one fresh record of each kind as the maker, rejects it as the checker
 * through the same commands the screens send, then reads the row straight from SAP and
 * checks its status is 03 and its remark is the checker's text. WRITES TO SAP: one test
 * sanction, drawdown, receipt and customer request, each left rejected.
 *
 *   node --env-file-if-exists=.env tools/live-rejections.mjs
 *
 * Needs the NIIF VPN tunnel, like every live call (the SAP password is built into server/integrations/sap/client.mjs).
 */
import { spawn } from "node:child_process";
import { loadServices, sapRequest } from "../server/integrations/sap/client.mjs";
import { createRequest } from "../server/integrations/sap/customer-requests.mjs";

const PORT = "3397";
const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, "");
const services = loadServices();
const results = [];

const proc = spawn(process.execPath, ["--env-file-if-exists=.env", "server/index.mjs"], {
  env: { ...process.env, PORT, MAIL_TRANSPORT: "json" },
  stdio: ["ignore", "pipe", "pipe"],
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("The LAS server did not start.")), 15000);
  proc.stdout.once("data", () => (clearTimeout(timer), resolve()));
});
const url = `http://127.0.0.1:${PORT}/api/`;
async function req(route, body, cookie) {
  const r = await fetch(url + route, {
    method: body ? "POST" : "GET",
    headers: { ...(body && { "Content-Type": "application/json" }), ...(cookie && { cookie }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: r.status, data: await r.json().catch(() => ({})), cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
const login = async (username) => (await req("login", { username, password: "LasDemo!2026" })).cookie;
const maker = await login("maker");
const checker = await login("checker");
const cmd = async (action, payload, who) => {
  const r = await req("command", { action, payload }, who);
  if (r.status !== 200) throw new Error(`${action}: HTTP ${r.status} ${r.data.error || JSON.stringify(r.data)}`);
  return r.data;
};
// The row as SAP holds it, read past LAS.
async function sapRow(serviceKey, set, filter) {
  const r = await sapRequest(services.get(serviceKey), "GET", set, `$filter=${encodeURIComponent(filter)}`);
  if (r.status !== 200) throw new Error(`Reading ${set}: HTTP ${r.status}`);
  return r.body.value?.[0];
}
async function check(name, run) {
  try {
    const { id, row, statusField, remarkField, remark } = await run();
    const ok = row && row[statusField] === "03" && String(row[remarkField]).toUpperCase() === remark.toUpperCase();
    results.push([name, id, row?.[statusField], row?.[remarkField], ok ? "PASS" : "FAIL"]);
  } catch (e) {
    results.push([name, "", "", e.message, "FAIL"]);
  }
}

try {
  await check("Sanction (T001)", async () => {
    const saved = await cmd("proposalCreate", {
      companyCode: "1000",
      partner: "0700000461",
      requested: 1000,
      startDate: "2026-10-19",
      endDate: "2027-10-18",
      penalCharges: 2,
      loanType: "LAS",
      collateralLines: [{ productType: "23B", entitySet: "InvestmentCertificate", securityClass: "400012", quantity: 10, collateralValue: 5000, ltvPercent: 40 }],
    }, maker);
    const remark = `Live test ${stamp}: LTV too high, sanction rejected`;
    await cmd("proposalReject", { id: saved.id, reference: remark }, checker);
    const [cc, srNo] = saved.id.split("/");
    return { id: saved.id, remark, statusField: "Status", remarkField: "Remark", row: await sapRow("lasSanction", "LasSanction", `CompanyCode eq '${cc}' and SrNo eq '${srNo}'`) };
  });

  await check("Drawdown (T004)", async () => {
    const made = await cmd("drawdownRequest", {
      proposalId: "9990/10000064",
      productType: "23A",
      startDate: "2026-10-19",
      endDate: "2027-10-18",
      amount: 100,
      interestCategory: "1",
      rate: 3,
      frequency: "01",
      interestCalc: "3",
      monthEnd: "02",
      fees: [],
    }, maker);
    const remark = `Live test ${stamp}: drawdown rejected, documents missing`;
    await cmd("requestDecide", { id: made.id, decision: "Reject", reason: remark }, checker);
    const [cc, srNo] = made.id.split("/");
    return { id: made.id, remark, statusField: "Status", remarkField: "Remark", row: await sapRow("lasDrawdown", "LasDrawdown", `CompanyCode eq '${cc}' and SrNo eq '${srNo}'`) };
  });

  await check("Receipt (T007)", async () => {
    const made = await cmd("receiptSubmit", {
      receipts: [{ companyCode: "9990", customer: "700000461", sanctionNo: "100053", disbursement: "", purpose: "08", utrType: "R", utrNo: `LT${stamp}`, date: "2026-10-19", amount: 1 }],
    }, maker);
    const id = String(made.id).split(", ")[0];
    const remark = `Live test ${stamp}: UTR not found in the bank statement`;
    await cmd("receiptReject", { id, reason: remark }, checker);
    const srNo = id.split("/").pop();
    return { id, remark, statusField: "Zstatus", remarkField: "Remark", row: await sapRow("lasReceipt", "LasWebReceipt", `SrNo eq '${srNo}'`) };
  });

  await check("Customer request (LasWebTP)", async () => {
    // Created straight in SAP (the screen's Send request needs an emailed OTP); rejected through LAS.
    const made = await createRequest(services.get("lasWeb"), {
      vendorLegalName: `LAS Live Test ${stamp}`,
      vendorPhoneCode: "+91",
      vendorPhone: "9000000000",
      vendorEmail: "om.a@fourthsignal.com",
      vendorType: "Organization",
      yearEstablished: "2010",
      currency: "INR",
      registrationNumber: `TEST${stamp.slice(-10)}`,
      msmeStatus: "Not registered",
      registeredAddress1: "Test address",
      registeredCity: "Mumbai",
      registeredState: "Maharashtra",
      registeredPostalCode: "400001",
      registeredCountry: "India",
      pan: `ZZ${"TST"}${stamp.slice(-4)}Z`,
      gstin: "",
      aadhaar: "",
      accountHolderName: "LAS Live Test",
      bankName: "HDFC Bank",
      branchName: "Fort",
      accountNumber: "000000000001",
      ifsc: "HDFC0000001",
    }, "maker");
    const remark = `Live test ${stamp}: PAN does not match the name`;
    await cmd("customerRequestReject", { id: made.id, reason: remark }, checker);
    return { id: made.id, remark, statusField: "status", remarkField: "remark", row: await sapRow("lasWeb", "LasWebTP", `RequestID eq '${made.id}'`) };
  });
} finally {
  proc.kill();
}

console.table(results.map(([kind, id, status, remark, result]) => ({ kind, id, status, remark, result })));
process.exitCode = results.every((r) => r[4] === "PASS") ? 0 : 1;
