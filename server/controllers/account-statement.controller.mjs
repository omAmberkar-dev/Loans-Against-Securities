import { readFileSync } from "node:fs";
import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { ALLOCATION_SET, readFlowTypes } from "../integrations/sap/allocation.mjs";
import { readAll } from "../integrations/sap/security-class.mjs";
import { DomainError } from "../services/errors.mjs";
import { buildStatement, statementQuery } from "../services/account-statement.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const policyFile = () => process.env.DPD_POLICY_CONFIG || new URL("../../config/dpd-policy.json", import.meta.url);
const round2 = (n) => Math.round(n * 100) / 100;

/*
 * GET /api/reports/statement?sanction=&from=&to=
 * The Statement of Account (services/account-statement.mjs) of one sanctioned facility: its base
 * figures (the sanction, what its approved drawdowns drew, their rate, the tenure and repayment
 * frequency, from the workspace) and every dated entry of the period, from SAP's dues (T008), the
 * flow types' categories (TRM master) and the receipts' allocation history (T013). Read only.
 */
export async function getAccountStatement({ res, url }) {
  const query = statementQuery(Object.fromEntries(url.searchParams));
  const policy = JSON.parse(readFileSync(policyFile(), "utf8"));
  const [s, flows, types] = await Promise.all([
    loadWorkspace(),
    readAll(sapService("lasAllocation"), ALLOCATION_SET, "", "dues"),
    readFlowTypes(sapService("trmMaster")),
  ]);
  const p = s.proposals.find((x) => x.agreement && unpadded(x.sanctionNo) === unpadded(query.sanction));
  if (!p) throw new DomainError(`No sanctioned facility has Sanction No. ${query.sanction}.`, 404);
  const drawdowns = s.requests.filter(
    (r) => r.type === "Drawdown" && r.status === "Approved" && r.sapInstrument?.number && unpadded(r.sanctionNo) === unpadded(p.sanctionNo),
  );
  const disbursed = drawdowns.reduce((a, d) => a + (Number(d.amount) || 0), 0);
  const rates = [...new Set(drawdowns.map((d) => d.terms?.rate).filter((r) => r !== null && r !== undefined))];
  const weighted = disbursed ? drawdowns.reduce((a, d) => a + (Number(d.terms?.rate) || 0) * (Number(d.amount) || 0), 0) / disbursed : null;
  const categories = [...new Set(drawdowns.map((d) => d.terms?.interestCategory).filter(Boolean))];
  const frequencies = [...new Set(drawdowns.map((d) => d.terms?.repaymentFreq || d.terms?.repaymentType).filter(Boolean))];
  const account = {
    companyCode: p.companyCode,
    sanctionNo: unpadded(p.sanctionNo),
    customerNo: unpadded(p.partner),
    customerName: s.customers.find((c) => unpadded(c.sapCustomer) === unpadded(p.partner))?.name || p.partnerDesc || "",
    deals: drawdowns.map((d) => unpadded(d.sapInstrument.number)),
    drawdowns: drawdowns.length,
    sanctioned: p.sanction ?? p.requested ?? 0,
    disbursed,
    rate: weighted === null ? null : round2(weighted),
    rateMixed: rates.length > 1,
    rateType: categories.length === 1 ? categories[0] : categories.length > 1 ? "Mixed" : "",
    tenureMonths: p.tenure ?? null,
    startDate: p.startDate || "",
    endDate: p.endDate || "",
    repaymentFrequency: frequencies.length === 1 ? frequencies[0] : frequencies.length > 1 ? "Mixed" : "",
    currency: p.currency || "INR",
  };
  const statement = buildStatement({
    flows,
    receipts: s.receipts,
    query,
    policy,
    categoryOf: (flowType) => types.get(flowType)?.category || "",
    account,
    rateOf: () => p.penalCharges ?? null,
  });
  return sendJson(res, 200, { source: "sap", generatedAt: new Date().toISOString(), ...statement });
}
