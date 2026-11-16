/*
 * Values a loan book read from SAP (collateral-book.mjs) with TPI's pledging and FSDB's prices:
 * collateral-monitor.mjs liveValuation, given the book instead of reading it.
 *
 * The frontend has its own version of this module (src/local-api/browser/collateral-valuation.js),
 * which hands the book to the backend (POST /api/collateral-monitoring/live-value): the SAP read is
 * the browser's, TPI and FSDB the backend's (human, 2026-11-13: "SAP call first via FE, then the
 * other 2 calls via BE"). Here, on the server (the tests' server mode), it is a function call.
 */
import { liveValuation } from "./collateral-monitor.mjs";

export const valueBook = (book, { date = "" } = {}) => liveValuation({ readBook: async () => book, date });
