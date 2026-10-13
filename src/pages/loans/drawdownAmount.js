/*
 * The Drawdown Amount field's shorthand, for that field only: the shared parser's
 * h (hundred), T (thousand), L (lakh) and Cr (crore), case-insensitive, with optional
 * spaces, decimals and grouped digits, plus M for million (1M = 10,00,000), which the
 * shared parser refuses as ambiguous for every other amount field. Anything else is an
 * error, never a guess ("1x", "1T2", "2Cr5", "1.2.3L").
 */
import { parseAmount } from "../../utils/amount.js";
import { fmtAmount } from "./loanRules.js";

const MILLION = /^(\d+(?:\.\d+)?)\s*m$/i;
const INVALID = "Enter an amount such as 2,50,000, 2.5L, 1.5T, 2Cr or 1.5M.";

/* { value } for a readable amount (a plain number), { error } otherwise; empty is { value: null }. */
export function parseDrawdownAmount(input) {
  const raw = String(input ?? "").trim();
  const m = MILLION.exec(raw);
  if (m) return { value: Math.round(Number(m[1]) * 1e6 * 100) / 100 };
  const r = parseAmount(raw);
  return r.error ? { error: INVALID } : r;
}

/* The figure as the field shows it: Indian grouping for INR, international otherwise. */
export const formatDrawdownAmount = (n, currency = "INR") => fmtAmount(n, currency);
