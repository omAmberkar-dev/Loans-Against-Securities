/*
 * Values a loan book read from SAP (collateral-book.mjs) with TPI's pledging and FSDB's prices:
 * collateral-monitor.mjs liveValuation, given the book instead of reading it.
 * A function call on the backend, which alone reads SAP (docs/SAP-CONNECTION-MODES.md).
 */
import { liveValuation } from "./collateral-monitor.mjs";

export const valueBook = (book, { date = "" } = {}) => liveValuation({ readBook: async () => book, date });
