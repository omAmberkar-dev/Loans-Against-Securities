/*
 * Stands in for server/integrations/collateral-valuation.mjs in the frontend build: the loan book this
 * tab read from SAP goes to the LAS backend, which values it with TPI's pledging and FSDB's prices
 * (their keys stay there) and the monitoring runs it keeps (POST /api/collateral-monitoring/live-value).
 */
import { backend } from "./backend.js";

export const valueBook = (book, { date } = {}) => backend("/collateral-monitoring/live-value", { date, loans: book.loans, securities: book.securities });
