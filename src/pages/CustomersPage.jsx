/*
 * Customer onboarding: the Customer Onboarding Approvals queue. The maker sends a request with
 * + Customer (the Request customer account dialog); the checker approves it from the queue.
 * Portal applications (human, 2026-10-27): the applications customers submit on the Customer
 * Onboarding portal, the maker's queue or the checker's (customers/PortalApplications.jsx).
 * Portal change requests: the changes customers request on the portal to their saved details
 * (customers/PortalChangeRequests.jsx).
 * Details updates: the Demat / Bank details customers asked LAS to add to their record, which a maker applies or
 * declines (customers/PortalDetailsRequests.jsx).
 */
import { Plus } from "lucide-react";
import React from "react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { CustomerRequestQueue } from "./customers/CustomerRequestQueue.jsx";
import { PortalChangeRequests } from "./customers/PortalChangeRequests.jsx";
import { VendorRequestScreen } from "./customers/VendorRequestScreen.jsx";
export function CustomersPage() {
  const { checker, data, maker, tab, tabs } = useWorkspace();
  const [requesting, setRequesting] = React.useState(false);
  const portal = maker || checker;
  return (
    <>
      {portal && (
        <div className="cust-tabs-row">
          {tabs([
            ["requests", "Customer requests"],
            ["portal-changes", "Change requests"],
          ])}
          {maker && tab !== "portal-changes" && (
            <button type="button" className="cq-button primary" onClick={() => setRequesting(true)}>
              <Plus size={16} /> Add New Customer
            </button>
          )}
        </div>
      )}
      {portal && tab === "portal-changes" ? (
        <PortalChangeRequests />
      ) : (
        <CustomerRequestQueue
          requests={data.customerRequests || []}
          store={data.customerStore}
          onNew={maker ? () => setRequesting(true) : undefined}
        />
      )}
      {requesting && <VendorRequestScreen onClose={() => setRequesting(false)} />}
    </>
  );
}
