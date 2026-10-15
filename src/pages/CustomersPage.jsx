/*
 * Customer onboarding: the Customer Onboarding Approvals queue. The maker sends a request with
 * + Customer (the Request customer account dialog); the checker approves it from the queue.
 */
import React from "react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { CustomerRequestQueue } from "./customers/CustomerRequestQueue.jsx";
import { VendorRequestScreen } from "./customers/VendorRequestScreen.jsx";
export function CustomersPage() {
  const { data, maker } = useWorkspace();
  const [requesting, setRequesting] = React.useState(false);
  return (
    <>
      <CustomerRequestQueue
        requests={data.customerRequests || []}
        store={data.customerStore}
        onNew={maker ? () => setRequesting(true) : undefined}
      />
      {requesting && <VendorRequestScreen onClose={() => setRequesting(false)} />}
    </>
  );
}
