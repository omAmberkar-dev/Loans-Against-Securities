/*
 * The hold on a portal loan application that is with the customer for correction, asked before the maker's or checker's
 * move on it (controllers/command.controller.mjs). On the server it reads LAS's origin store (portal-loan-pushback.mjs
 * assertNotWithCustomer). The frontend runs the same command in the browser, where there is no file: it swaps this module
 * for src/local-api/browser/portal-loan-guard.js (vite.config.mjs), which asks the backend.
 */
import { assertNotWithCustomerAsync } from "./portal-loan-pushback.mjs";

export async function assertLoanNotWithCustomer(action, payload) {
  await assertNotWithCustomerAsync(action, payload);
}
