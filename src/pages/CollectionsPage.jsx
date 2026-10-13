/*
 * Collections (named "Collections & invoicing" until 2026-10-13): the maker/checker
 * receipt workflow (collections/ReceiptWorkflow.jsx) and nothing else. The page's own tabs (Receipts &
 * allocation, Interest invoices, Mandates & auto-debit, Loan servicing) were removed for
 * every role (human, 2026-10-12); their commands remain on the server.
 */
import React from "react";
import { ReceiptWorkflow } from "./collections/ReceiptWorkflow.jsx";

export function CollectionsPage() {
  return <ReceiptWorkflow />;
}
