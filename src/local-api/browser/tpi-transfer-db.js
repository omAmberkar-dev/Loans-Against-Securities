/*
 * Stands in for server/integrations/tpi-transfer-db.mjs in the frontend build: TPI's database and its
 * login stay on the LAS backend (GET / POST /api/svc/tpi-transfer, tpi-transfer.controller.mjs, which
 * checks each line is Pledged in TPI before writing).
 */
import { backend } from "./backend.js";

export const readTransfersDb = ({ companyCode = "" } = {}) => backend(`/svc/tpi-transfer?${new URLSearchParams({ companyCode })}`);
export const insertTransferDb = async (transfer) => (await backend("/svc/tpi-transfer", { transfer })).record;
// The Collateral Sale's orders (GET / POST /api/svc/tpi-sale).
export const readSaleOrdersDb = ({ companyCode = "" } = {}) => backend(`/svc/tpi-sale?${new URLSearchParams({ companyCode })}`);
export const insertSaleOrderDb = async (order) => (await backend("/svc/tpi-sale", { order })).record;
export const checkTpiDb = () => [];
export const closeTpiDb = async () => {};
