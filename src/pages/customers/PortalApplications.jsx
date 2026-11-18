/*
 * Customer onboarding → Portal applications (human, 2026-10-27): the applications customers
 * submit on the Customer Onboarding portal, read live from its LAS API through the LAS server
 * (nothing is kept in LAS). Every application is read (queue=all) and split by the status tabs
 * every stage has (components/Tabs.jsx): Pending is what waits for this user (the maker's
 * queue, or the checker's; an admin, who holds both roles, both), Approved the portal's
 * "active", Reversed the ones returned to the customer, Rejected and All. One waiting for the
 * other role shows under All only. The user acts as whichever queue an application is in.
 * Laid out as the Customer Onboarding Approvals panel (styles/customerQueue.css, .cq); a
 * name opens the application (PortalApplicationDialog.jsx). One the customer corrected and
 * resubmitted after a return carries a small icon after its name ("Resubmitted · round N" on hover).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { localDate } from "../../utils/format.js";
import { AlertCircle, Building2, History, RefreshCw, Search } from "lucide-react";
import { Illustration } from "../../components/Illustration.jsx";
import { getPortalApplications } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import {
  STATUS_TABS,
  StatusTabs,
  inStatusTab,
} from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import {
  PortalApplicationDialog,
  portalStatus,
  resubmittedLabel,
} from "./PortalApplicationDialog.jsx";
import { StatusBadge } from "./cqShared.jsx";

import {
  LayoutToolbar,
  useTableLayout,
} from "../../components/TableLayouts.jsx";
import { sortRows } from "../../tables/layout.js";
import { Skeleton } from "../../components/Skeleton.jsx";

const COLUMNS = [
  { key: "legal_name", label: "Customer Legal Name", width: "24%" },
  { key: "pan", label: "PAN", width: "11%" },
  { key: "gstin", label: "GSTIN", width: "15%" },
  { key: "email", label: "Email", width: "20%" },
  { key: "submission_round", label: "Round", width: "6%" },
  { key: "submitted_at", label: "Submitted", width: "11%" },
  { key: "status", label: "Status", width: "13%" },
];
const SEARCH_KEYS = ["id", "legal_name", "pan", "gstin", "email"];
const day = (v) => {
  const d = new Date(String(v || "").replace(" ", "T"));
  return v && !Number.isNaN(d.getTime())
    ? localDate(d)
    : v || "";
};
const EMPTY = {
  pending: ["Nothing needs review", ""],
  approved: [
    "No approved applications",
    "Applications the checker approves will show up here.",
  ],
  reversed: [
    "No returned applications",
    "Applications returned to the customer for correction will show up here.",
  ],
  rejected: [
    "No rejected applications",
    "Applications rejected by the maker or the checker will show up here.",
  ],
  all: [
    "No portal applications yet",
    "Applications customers submit on the portal will show up here.",
  ],
};
const DONE = {
  submit: "submitted for the checker's approval",
  approve: "approved",
  reject: "rejected",
};

/* An application's status in the tabs' words, for this user: "Pending" when it waits for them. */
const tabStatus = (r, mine) => {
  if (mine(r)) return "Pending";
  return (
    { active: "Approved", returned: "Returned", rejected: "Rejected" }[
      String(r.status || "").toLowerCase()
    ] || "In review"
  );
};

export function PortalApplications() {
  const { data, maker, checker, setNotice } = useWorkspace();
  const queue = maker && checker ? "all" : maker ? "maker" : "checker";
  const layoutControl = useTableLayout("portal-applications", COLUMNS);
  const displayedColumns = layoutControl.shown;
  const [tab, setTab] = useState("all");
  /* The role this user acts as on an application: the queue it is in, when it is theirs. */
  const roleFor = (r) =>
    (r?.queue === "maker" && maker) || (r?.queue === "checker" && checker)
      ? r.queue
      : null;
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(null);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    return getPortalApplications("all")
      .then(setRows)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [queue]);
  // Read again with every workspace refresh (App.jsx: every 10 s and on clicks).
  useEffect(() => {
    load();
  }, [load, data]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortRows(
      (rows || []).filter(
        (r) =>
          inStatusTab(tab, tabStatus(r, roleFor)) &&
          (!q ||
            SEARCH_KEYS.some((k) =>
              String(r[k] ?? "")
                .toLowerCase()
                .includes(q),
            )),
      ),
      COLUMNS,
      { ...layoutControl.layout, subtotals: [] },
    );
  }, [rows, search, tab, JSON.stringify(layoutControl.layout.sort)]);
  const openRow = rows?.find((r) => r.id === open);

  return (
    <div
      className={
        "cq" +
        (layoutControl.layout.density === "comfortable"
          ? " layout-comfortable"
          : "")
      }
    >
      <section className="cq-panel">
        <div className="cq-status-tabs">
          <StatusTabs
            keys={STATUS_TABS.map(([key]) => key)}
            active={tab}
            onSelect={setTab}
            count={(key) =>
              (rows || []).filter((r) =>
                inStatusTab(key, tabStatus(r, roleFor)),
              ).length
            }
          />
        </div>

        {error && (
          <div className="cq-banner-wrap">
            <div className="cq-banner" role="alert">
              <AlertCircle size={16} />
              <div>The portal applications could not be loaded: {error}</div>
              <button type="button" className="cq-retry" onClick={load}>
                Retry
              </button>
            </div>
          </div>
        )}

        <div className="cq-toolbar">
          <label className="cq-search">
            <Search size={16} />
            <input
              aria-label="Search portal applications"
              placeholder="Search name, PAN, GSTIN or email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {/* The count at the left with the search; Layout and the buttons at the right. */}
          <span className="cq-count">
            {visible.length} of{" "}
            {
              (rows || []).filter((r) =>
                inStatusTab(tab, tabStatus(r, roleFor)),
              ).length
            }{" "}
            Records
          </span>
          <div className="cq-toolbar-end">
            <LayoutToolbar control={layoutControl} grouping={false} units={false} inline />
            <button
              type="button"
              className="cq-button ghost"
              disabled={loading}
              onClick={load}
              title="Read the queue from the portal again"
            >
              {loading ? <Loader /> : <RefreshCw size={13} />} Refresh
            </button>
          </div>
        </div>

        {rows === null ? (
          !error && (
            <Skeleton variant="table" rows={5} label="Loading the queue from the portal" />
          )
        ) : (
          <div className="cq-table-wrap">
            <table className="cq-table">
              <thead>
                <tr>
                  {displayedColumns.map((c) => (
                    <th key={c.key} style={{ width: c.width }}>
                      <button
                        type="button"
                        onClick={() => layoutControl.sortBy(c.key)}
                      >
                        {c.label}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td
                      colSpan={displayedColumns.length}
                      className="cq-empty-cell"
                    >
                      <div className="cq-empty">
                        <Illustration name={search ? "search" : "onboarding"} size={104} />
                        <b>
                          {search ? "No matching applications" : EMPTY[tab][0]}
                        </b>
                        <span>
                          {search
                            ? "Nothing matches your search. Try another name, PAN, GSTIN or email."
                            : tab === "pending"
                              ? queue === "checker"
                                ? "Applications the maker submits for approval will show up here."
                                : "Applications customers submit on the portal will show up here."
                              : EMPTY[tab][1]}
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  visible.map((r) => (
                    <tr key={r.id}>
                      {displayedColumns.map((c) => (
                        <td
                          key={c.key}
                          title={
                            c.key === "legal_name" || c.key === "status"
                              ? undefined
                              : String(r[c.key] ?? "") || undefined
                          }
                        >
                          {c.key === "legal_name" ? (
                            <button
                              type="button"
                              className="cq-identity table-link"
                              aria-label={`Open ${r.legal_name}`}
                              onClick={() => setOpen(r.id)}
                            >
                              <span className="cq-avatar">
                                <Building2 aria-hidden="true" />
                              </span>
                              <span>{r.legal_name}</span>
                              {r.submission_round > 1 && (
                                <span
                                  className="cq-resubmitted"
                                  role="img"
                                  aria-label={resubmittedLabel(r.submission_round)}
                                  data-tip={resubmittedLabel(r.submission_round)}
                                >
                                  <History aria-hidden="true" />
                                </span>
                              )}
                            </button>
                          ) : c.key === "status" ? (
                            <StatusBadge value={portalStatus(r.status)} />
                          ) : c.key === "submitted_at" ? (
                            day(r.submitted_at)
                          ) : (
                            r[c.key]
                          )}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {open != null && (
        <PortalApplicationDialog
          id={open}
          role={roleFor(openRow)}
          canCreateSap={checker}
          onDone={(r, action, to) => {
            const name = openRow?.legal_name || "The application";
            const sap = r.sapCustomer
              ? ` SAP customer ${r.sapCustomer}${r.adopted ? " (already in SAP)" : " created"}${r.t009RequestId ? `, kept in T009 as request ${r.t009RequestId}` : ""}.` +
                // T009 already held another demat account for the customer: LAS kept it, nothing of the portal's was merged in.
                (r.dematConflicts?.length ? ` T009 already holds a different ${r.dematConflicts.join(", ")} for this customer; LAS kept its own Demat details.` : "")
              : "";
            if (action === "sap") return setNotice(`${name}:${sap}`);
            setNotice(
              `${name} was ${action === "return" ? (to === "maker" ? "returned to the maker" : "returned to the customer") : DONE[action]}.${sap}`,
            );
            setOpen(null);
            load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
