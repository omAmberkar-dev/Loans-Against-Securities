/*
 * Fee/Charges of a sanction or a drawdown, SAP side. The maker enters them with the
 * application or the drawdown request; they are posted when SAP generates the deal's
 * number at the checker's Approve (human, 2026-10-08) — the facility (Sanction No) for an
 * application, the Interest Rate Instrument for a drawdown — because the fee needs it.
 *
 * Each fee is one AdditionalFlow ("other flow") of the deal, through ZFS_SD_TRMDEALITEM
 * (service "trmDealItem"), from its $metadata read on 2026-10-08:
 *   key       CompanyCode, FinancialTransaction, Side (Immutable), FlowKey (Computed)
 *   required  CompanyCode, FinancialTransaction, FlowType, PaymentDate
 *   FlowType (4)       the fee's flow type
 *   PaymentAmount      its amount
 *   PaymentDate        its date (Edm.Date)
 *   FlowSign (1)       "Direction of Flow" — always "-" (human, 2026-10-08)
 *   PaymentCur (3)     "Payment Currency" — always "INR" (human, 2026-10-08)
 * (MainFlow has the same fields but its FlowSign and PaymentCur are Computed; it is not
 * the place for a fee.)
 *
 * The flow types offered are SAP's own (ZFS_SD_TRMMASTER FlowType, of contract type 5,
 * the contract type of both 23A and FAC), kept to the codes in config/sap-services.json
 * trmDealItem.defaults.FeeFlowTypes: SAP's IsRelevantForFee is false on every flow type,
 * so it cannot choose them.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const FEE_DIRECTION = "-";
export const FEE_CURRENCY = "INR";
/* The contract type of 23A (Loan Txn: LAS) and FAC (Bank Facility), from ProductType. */
export const FEE_CONTRACT_TYPE = "5";

/* The configured fee flow types, as SAP describes them: [{ code, name }]. */
export async function readFeeFlowTypes(masterService, codes) {
  const wanted = (codes || []).map((c) => String(c).trim()).filter(Boolean);
  if (!wanted.length) return [];
  const rows = await readAll(
    masterService,
    "FlowType",
    `$filter=${encodeURIComponent(`ContractType eq '${FEE_CONTRACT_TYPE}'`)}`,
    "flow type list",
  );
  const byCode = new Map(rows.map((r) => [String(r.FlowType).trim(), String(r.FlowTypeName ?? "").trim()]));
  // In the configured order; a code SAP does not have is never offered.
  return wanted.filter((c) => byCode.has(c)).map((code) => ({ code, name: byCode.get(code) }));
}

/* One fee → its AdditionalFlow create body on deal companyCode/number. */
export const buildFeePayload = (companyCode, number, f) => ({
  CompanyCode: companyCode,
  FinancialTransaction: number,
  FlowType: f.flowType,
  PaymentDate: f.date,
  PaymentAmount: f.amount,
  FlowSign: FEE_DIRECTION,
  PaymentCur: FEE_CURRENCY,
});

/*
 * The fees not yet posted, one POST each, in order. `posted` is how many an earlier
 * Approve already posted (never posted twice); returns the new count. A refusal stops
 * at that fee, with the count so far on the error (feesPosted), so the next Approve posts
 * only what is left. Never retried: SAP numbers each flow.
 */
export async function postFees(service, companyCode, number, fees, posted = 0) {
  let done = posted;
  for (const f of (fees || []).slice(posted)) {
    const res = await sapRequest(service, "POST", "AdditionalFlow", "", buildFeePayload(companyCode, number, f));
    if (res.status !== 201 && res.status !== 200) {
      const said =
        res.status === 502
          ? `SAP could not be reached, so fee ${done + 1} was not confirmed. ${odataErrorMessage(res.body)} Check deal ${number}'s other flows before approving again.`
          : odataErrorMessage(res.body, `HTTP ${res.status}.`);
      throw Object.assign(
        new DomainError(
          `Fee/Charge posting failed (fee ${done + 1} of ${fees.length}, flow type ${f.flowType}, ${f.amount} INR on ${f.date}) on deal ${number}. ${said}`,
          res.status === 502 ? 503 : 502,
        ),
        { feesPosted: done, audit: "SAP_FEE_FAILED" },
      );
    }
    done++;
  }
  return done;
}
