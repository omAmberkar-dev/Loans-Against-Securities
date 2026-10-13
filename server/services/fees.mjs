/* A sanction's or a drawdown's Fee/Charges as the maker enters them: flow type, amount and
   date per row (server/integrations/sap/fees.mjs posts them to SAP at the checker's
   Approve). None is fine; every row given must be complete. */
import { check, date, number } from "./validation.mjs";

export function feesOf(list) {
  if (list === undefined || list === null || list === "") return [];
  check(Array.isArray(list), "Fee/Charges must be a list of rows.");
  return list.map((f, i) => {
    const n = `Fee/Charges row ${i + 1}: `;
    const flowType = String(f?.flowType ?? "").trim();
    check(/^[A-Z0-9]{1,4}$/i.test(flowType), n + "select a flow type.");
    check(f?.amount !== "" && f?.amount != null && Number(f.amount) > 0, n + "enter an amount above zero.");
    check(/^\d{4}-\d{2}-\d{2}$/.test(String(f?.date ?? "")), n + "enter a valid date.");
    return { flowType: flowType.toUpperCase(), amount: number(f.amount, 0.01), date: date(f.date) };
  });
}
