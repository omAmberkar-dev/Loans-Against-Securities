/*
 * The hold on a portal loan application that is with the customer for correction, asked before the maker's or checker's
 * move on it (controllers/command.controller.mjs). On the server it reads LAS's origin store (portal-loan-pushback.mjs
 * assertNotWithCustomer). The command runs on the backend only (docs/SAP-CONNECTION-MODES.md).
 */
import { assertNotWithCustomerAsync } from "./portal-loan-pushback.mjs";

export async function assertLoanNotWithCustomer(action, payload) {
  await assertNotWithCustomerAsync(action, payload);
}
