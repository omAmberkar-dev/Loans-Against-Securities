/*
 * The Fees & Charges of a customer's sanctions and drawdowns, for the portal's Application & Sanction and Loans & Drawdown screens (2026-11-23).
 * Nothing is calculated or typed here: each fee is the maker's own row in SAP's fee register (ZFS_LAS_WEB_T005, sap/fee-register.mjs), read live on
 * every journey, so a change the maker makes in LAS (their Edit application, or the drawdown's Verify & forward) shows at the customer's next read.
 *
 *   key        T005's SrNo is the request's own number: the Sanction Request No. of the application (BelongsTo SANCTION) or the Drawdown Request ID
 *              (BelongsTo DRAWDOWN), one number range, so a fee can only ever be matched to its own sanction or drawdown, and the journey only
 *              asks for the customer's own numbers
 *   fee        { id, description, flowType, amount, currency, date, status, posted, tax, total }
 *     description   SAP's own name of the flow type (readFlowTypes), the flow type itself when SAP gives none
 *     status        pending (saved by the maker, not yet posted to the TRM deal) or posted (the checker's Approve posted it; the row names the deal)
 *     tax           { cgst, sgst, igst, total } once SAP has charged GST on the posted fee (the same GST flows the Invoice screen shows, matched on
 *                   the deal and the flow type), else null: it is never estimated, and a fee still pending says so
 *     total         amount + tax.total when the tax is known, else null (a total that left the tax out would mislead)
 *
 * SAP's table holds one fee per request (fee-register.mjs ONE_FEE), so a list holds at most one; the shape allows more for when SAP adds a line number.
 * A read that fails leaves `available` false and every list empty, never a fee list that is wrong; under `node --test` nothing is read unless a
 * test injects `deps.readFees`.
 */
import { readFlowTypes } from "./sap/allocation.mjs";
import { sapService } from "./sap/customer.mjs";
import { BELONGS_TO, readFeeRows } from "./sap/fee-register.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/* The GST SAP charged on a posted fee: the Fee rows of the invoice report on the same deal and flow type (their cgst / sgst / igst), or null. */
export function taxOfFee(fee, invoiceGroups = []) {
  if (!fee.posted || !unpadded(fee.dealNo)) return null;
  const rows = invoiceGroups.flatMap((g) => g.rows || []).filter((r) => r.kind !== "Due" && text(r.flowType) === fee.flowType && unpadded(r.disbursementNo) === unpadded(fee.dealNo));
  if (!rows.length) return null;
  const sum = (key) => round2(rows.reduce((t, r) => t + (Number(r[key]) || 0), 0));
  const tax = { cgst: sum("cgst"), sgst: sum("sgst"), igst: sum("igst") };
  return { ...tax, total: round2(tax.cgst + tax.sgst + tax.igst) };
}

/* One T005 row → the customer's fee. `types` is SAP's flow types (Map), `groups` the invoice report's groups for the tax. */
export function feeOf(row, { types = new Map(), groups = [] } = {}) {
  const flowType = text(row.FlowType);
  const fee = {
    id: `${text(row.BelongsTo).toLowerCase()}-${unpadded(row.SrNo)}-${flowType}`,
    description: text(types.get(flowType)?.name) || flowType,
    flowType,
    amount: round2(row.Amount),
    currency: text(row.Currency) || "INR",
    date: text(row.FeesDate),
    posted: !!text(row.TransactionNo),
    status: text(row.TransactionNo) ? "posted" : "pending",
    dealNo: text(row.TransactionNo),
  };
  const tax = taxOfFee(fee, groups);
  const { dealNo: _deal, ...shown } = fee;
  return { ...shown, tax, total: tax ? round2(fee.amount + tax.total) : null };
}

/*
 * The customer's fees, read once: { available, of(kind, srNo) → fees }. `loans` is readCustomerLoans' result (proposals, requests, invoices).
 * Only T005 rows whose SrNo is one of THIS customer's own request numbers, of the matching kind, are ever kept.
 */
export async function readCustomerFees(loans, deps = {}) {
  const sanctions = new Set((loans?.proposals || []).map((p) => unpadded(p.sapSrNo)).filter(Boolean));
  const drawdowns = new Set((loans?.requests || []).map((r) => unpadded(r.sapSrNo)).filter(Boolean));
  const none = { available: true, of: () => [] };
  if (!sanctions.size && !drawdowns.size) return none;
  const read = deps.readFees || (process.env.NODE_TEST_CONTEXT ? null : () => readFeeRows(sapService("lasFee")));
  if (!read) return { available: false, of: () => [] };
  try {
    // async: a service that is unavailable (sapService throws) is a rejection caught here, not a throw that leaves read() unhandled.
    const readTypes = deps.readTypes || (async () => readFlowTypes(sapService("trmMaster")));
    const [rows, types] = await Promise.all([read(), Promise.resolve().then(readTypes).catch(() => new Map())]);
    const own = { [BELONGS_TO.sanction]: sanctions, [BELONGS_TO.drawdown]: drawdowns };
    const mine = (rows || []).filter((r) => own[text(r.BelongsTo).toUpperCase()]?.has(unpadded(r.SrNo)));
    const groups = loans?.invoices || [];
    const of = (kind, srNo) => {
      const belongs = BELONGS_TO[kind];
      return mine
        .filter((r) => text(r.BelongsTo).toUpperCase() === belongs && unpadded(r.SrNo) === unpadded(srNo))
        .map((r) => feeOf(r, { types, groups }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.flowType.localeCompare(b.flowType));
    };
    return { available: true, of };
  } catch (e) {
    console.error(`CUSTOMER_FEES_NOT_READ: ${e.message}`);
    return { available: false, of: () => [] };
  }
}
