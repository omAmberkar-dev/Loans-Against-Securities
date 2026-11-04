import { readFileSync } from "node:fs";
import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { ALLOCATION_SET, dealSanction, readFlowTypes } from "../integrations/sap/allocation.mjs";
import { readAll } from "../integrations/sap/security-class.mjs";
import { DomainError } from "../services/errors.mjs";
import { FINAL_RUN, buildDpdReport, dpdQuery } from "../services/dpd-report.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
/* The classification bands and flow categories (config/dpd-policy.json), read per request so
   a change by compliance applies at once. */
const policyFile = () => process.env.DPD_POLICY_CONFIG || new URL("../../config/dpd-policy.json", import.meta.url);

/*
 * GET /api/reports/dpd?keyDate=&customer=&disbursement=&testRun=
 * The DPD / Ageing Report (services/dpd-report.mjs) from SAP as it is now: every
 * disbursement's dues (ZFS_LAS_WEB_T008), its flow types' categories (ZFS_SD_TRMMASTER), the
 * customers' names and the sanctions (the workspace). The web counterpart of the prototype's
 * sapevent dpd_generate (keyDate, custFrom, loanFrom, testRun), with one Customer No. and one
 * Disbursement No. in place of its ranges and no amount unit. A Test Run reads only; a final
 * run is refused before SAP is read (FINAL_RUN), as nothing could save its result.
 */
export async function getDpdReport({ res, url }) {
  const query = dpdQuery(Object.fromEntries(url.searchParams));
  if (!query.testRun) throw new DomainError(FINAL_RUN, 501);
  const policy = JSON.parse(readFileSync(policyFile(), "utf8"));
  const [s, flows, types] = await Promise.all([
    loadWorkspace(),
    readAll(sapService("lasAllocation"), ALLOCATION_SET, "", "dues"),
    readFlowTypes(sapService("trmMaster")),
  ]);
  const report = buildDpdReport({
    flows,
    query,
    policy,
    categoryOf: (flowType) => types.get(flowType)?.category || "",
    nameOf: (customer) => s.customers.find((c) => unpadded(c.sapCustomer) === customer)?.name || "",
    sanctionOf: (deal) => dealSanction(s, deal).sanctionNo,
    // The DPD amounts: what approved receipts paid by allocation (T013), at the sanction's penal rate.
    receipts: s.receipts,
    rateOf: ({ companyCode, disbursementNo, sanctionNo }) => {
      const p =
        dealSanction(s, disbursementNo).proposal ||
        s.proposals.find((x) => x.sanctionNo && unpadded(x.sanctionNo) === unpadded(sanctionNo) && (!companyCode || !x.companyCode || x.companyCode === companyCode));
      return p?.penalCharges ?? null;
    },
  });
  return sendJson(res, 200, {
    source: "sap",
    generatedAt: new Date().toISOString(),
    policy: { source: policy.source, bands: policy.bands },
    ...report,
  });
}
