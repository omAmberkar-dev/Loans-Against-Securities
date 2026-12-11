/*
 * Customer Onboarding Approvals: the checker's queue of Request customer account requests,
 * laid out as the vendor app's Vendor Onboarding Approvals screen (its CheckerVendorPage,
 * vendorTableShared and tableTone): heading and stat strip, an Approval Queue panel with
 * status tabs, a search / filter toolbar, a sortable table with a selection column, and a
 * pagination bar. Only what the store supports is wired: Approve (customerRequestApprove, which
 * emails the customer and the maker), Reject (the customer is emailed the reason), Return for
 * Correction, and Reverse of an approved request (SAP status 04). The vendor screen's SAP
 * re-trigger has no LAS counterpart, so it is not drawn. Styles are in styles/customerQueue.css (.cq).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { SearchSelect } from "../../components/Combo.jsx";
import {
  AlertCircle,
  Plus,
  Building2,
  CheckCircle2,
  Globe,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  RotateCcw,
  Search,
  Undo2,
  X,
  XCircle,
} from "lucide-react";
import { actOnPortalApplication, getPortalApplications, runCommand } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import {
  RejectDialog,
  ReturnDialog,
  ReverseDialog,
} from "./CustomerRequestActions.jsx";
import {
  STATUS_TABS,
  StatusTabs,
  inStatusTab,
} from "../../components/Tabs.jsx";
import { CustomerRequestDialog } from "./CustomerRequestDialog.jsx";
import { VendorRequestScreen } from "./VendorRequestScreen.jsx";
import { StatusBadge, statusTone } from "./cqShared.jsx";
import { Illustration } from "../../components/Illustration.jsx";
import { statusText } from "../../utils/lasStatus.js";

import {
  LayoutToolbar,
  useTableLayout,
} from "../../components/TableLayouts.jsx";
import { sortRows } from "../../tables/layout.js";
import { PortalApplicationDialog } from "./PortalApplicationDialog.jsx";
import { can } from "../../utils/authorizations.js";


/* The table's columns (the vendor screen's glance columns, with the customer's own fields). */
/* Customer RAQ No. (the 1000… series): the request's RequestID, numbered by SAP when the row
   is saved. Customer Id (the 7000… series): the business partner SAP created at the checker's
   approval, never shown before it exists (sapCustomerText). Names as the business uses them
   (human, 2026-10-29); neither is the registration number. */
const COLUMNS = [
  { key: "name", label: "Customer Legal Name", width: "17%" },
  { key: "id", label: "Customer RAQ No.", width: "9%" },
  { key: "sapCustomerText", label: "Customer Id", width: "9%" },
  { key: "type", label: "Customer Type", width: "8%" },
  { key: "gstin", label: "GSTIN", width: "12%" },
  { key: "city", label: "City", width: "7%" },
  { key: "phone", label: "Contact No", width: "8%" },
  { key: "email", label: "Email", width: "10%" },
  { key: "createdBy", label: "Maker", width: "5%" },
  { key: "status", label: "Status", width: "8%" },
];
const FILTERS = [
  { key: "type", label: "Customer Type" },
  { key: "city", label: "City" },
];
/*
 * The queue's status tabs: the same row as every other stage (components/Tabs.jsx
 * StatusTabs, human 2026-10-27): Pending, Approved, Reversed, Rejected and All. SAP keeps a
 * request returned to its maker as status 04, which reads "Reversed"
 * (server/integrations/sap/customer-requests.mjs), so the Reversed tab lists those as well as
 * reversed approvals; a request "Returned" in the local store counts there too.
 */

/* The SAP customer number, or why there is none yet: SAP assigns it only when the
   checker approves the request, so nothing is shown in its place before then. */
export const sapCustomerText = (r) =>
  r.sapCustomer || (r.status === "Rejected" ? "Not created" : "Pending approval");
/* A request as one flat row: what the table shows, sorts and searches. */
const toRow = (r) => ({
  id: r.id,
  sapCustomerText: sapCustomerText(r),
  sapCustomer: r.sapCustomer,
  name: r.name,
  type: r.type,
  gstin: r.values.gstin,
  city: r.values.registeredCity,
  phone: r.phone,
  email: r.email,
  createdBy: r.createdBy,
  status: r.status,
  request: r,
});
const SEARCH_KEYS = ["id", "sapCustomer", "name", "pan", "gstin", "email", "phone", "city"];

/* A portal application as a row of this table (2026-11-22, one list for both sources). Its status
   reads as the tabs do: Pending while it waits for this user, then Approved, Reversed (returned to
   the customer) or Rejected. `isPortal` marks the row: its icon is the globe, and its actions go to
   the portal (actOnPortalApplication), not to SAP's customer request. */
const toPortalRow = (a, mine) => ({
  id: `P-${a.id}`,
  portalId: a.id,
  isPortal: true,
  role: a.queue,
  mine,
  sapCustomerText: "Pending approval",
  sapCustomer: "",
  name: a.legal_name,
  type: "",
  gstin: a.gstin,
  city: "",
  phone: "",
  email: a.email,
  createdBy: "",
  status: mine
    ? "Pending"
    : { active: "Approved", returned: "Reversed", rejected: "Rejected" }[String(a.status || "").toLowerCase()] || "In review",
  request: a,
});

function pageNumbers(current, count) {
  const cur = current + 1;
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const set = new Set([
    1,
    count,
    cur,
    Math.max(1, cur - 1),
    Math.min(count, cur + 1),
  ]);
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push("…");
    out.push(n);
  });
  return out;
}

function PaginationBar({
  start,
  end,
  total,
  page,
  pages,
  size,
  onPage,
  onSize,
}) {
  const pager = (label, disabled, to, icon) => (
    <button
      type="button"
      className="cq-pager"
      aria-label={label}
      disabled={disabled}
      onClick={() => onPage(to)}
    >
      {icon}
    </button>
  );
  return (
    <div className="cq-pagination">
      <span role="status">
        Showing {total === 0 ? 0 : start}–{end} of {total} customers
      </span>
      <div className="cq-pages">
        {pager("First page", page === 0, 0, <ChevronsLeft size={14} />)}
        {pager(
          "Previous page",
          page === 0,
          page - 1,
          <ChevronLeft size={14} />,
        )}
        {pageNumbers(page, pages).map((n, i) =>
          n === "…" ? (
            <span key={`gap-${i}`} className="cq-gap">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              className={"cq-pager number" + (n === page + 1 ? " active" : "")}
              aria-label={`Page ${n}`}
              aria-current={n === page + 1 ? "page" : undefined}
              onClick={() => onPage(n - 1)}
            >
              {n}
            </button>
          ),
        )}
        {pager(
          "Next page",
          page >= pages - 1,
          page + 1,
          <ChevronRight size={14} />,
        )}
        {pager(
          "Last page",
          page >= pages - 1,
          pages - 1,
          <ChevronsRight size={14} />,
        )}
      </div>
      <label className="cq-rows">
        Rows
        {/* Any number of rows from 1 to 500 (custom rows per page, 2026-11-22). */}
        <input
          type="number"
          aria-label="Rows per page"
          min={1}
          max={500}
          step={1}
          value={size}
          onChange={(e) => {
            const n = Math.floor(Number(e.target.value));
            if (n >= 1) onSize(Math.min(500, n));
          }}
          style={{ width: "4.5em" }}
        />
      </label>
    </div>
  );
}

export function CustomerRequestQueue({ requests, onNew, store }) {
  const { data, maker, checker, reload, setNotice, user } = useWorkspace();
  // The checker's own actions: approve, reject, return for correction.
  // Only a checker (or admin) acts on a request; everyone else reads the queue.
  const canAct = can(user, "customerRequestApprove");
  // What the customer request store supports: SAP's table has a status but no remarks fields (see the server).
  const canReject = store?.canReject !== false;
  const canReturn = store?.canReturn !== false;
  const canReverse = store?.canReverse === true;
  const canResubmit = store?.canResubmit !== false;
  // A store that can neither reject nor return/reverse has nothing to list under those tabs.
  const tabs = STATUS_TABS.map(([key]) => key).filter(
    (key) =>
      (key !== "rejected" || canReject) &&
      (key !== "reversed" || canReverse || canReturn),
  );
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({});
  const layoutControl = useTableLayout("customer-request-queue", COLUMNS);
  const displayedColumns = layoutControl.shown;
  const sort = layoutControl.layout.sort[0]
    ? {
        key: layoutControl.layout.sort[0].col,
        direction: layoutControl.layout.sort[0].desc ? "desc" : "asc",
      }
    : null;
  useEffect(() => setPage(0), [JSON.stringify(layoutControl.layout)]);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(10);
  const [selected, setSelected] = useState(new Set());
  const [open, setOpen] = useState(null);
  const [rejecting, setRejecting] = useState(null); // the requests a Reject pop-up is open for
  const [returning, setReturning] = useState(null); // the request a Return for Correction pop-up is open for
  const [reversing, setReversing] = useState(null); // the approved request a Reverse Approval pop-up is open for
  const [editing, setEditing] = useState(null); // a request the maker is editing (pending) or correcting (returned)
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The portal's applications, read with the workspace (the Portal applications tab used to read them).
  const [portalApps, setPortalApps] = useState(null);
  const [portalError, setPortalError] = useState("");
  const portalRoleFor = (a) => ((a?.queue === "maker" && maker) || (a?.queue === "checker" && checker) ? a.queue : null);
  // Portal applications are for holders of the portal maker or checker grant (onboarding:submit / onboarding:approve):
  // without either, none are asked for or shown (the server refuses them too).
  const canPortal = can(user, "portalMakerAct") || can(user, "portalCheckerAct");
  const loadPortal = useCallback(
    () =>
      (canPortal ? getPortalApplications("all") : Promise.resolve([]))
        .then((list) => {
          setPortalApps(list);
          setPortalError("");
        })
        .catch((e) => setPortalError(e.message)),
    [canPortal],
  );
  useEffect(() => {
    loadPortal();
  }, [loadPortal, data]);
  // Checkers select what they can decide; a maker selects the portal applications waiting for the maker.
  const canSelect = canAct || maker;

  /* The maker's Edit on a request (2026-11-17, as a sanction's Edit before approval): any maker on one
     still waiting for the checker; its own maker on one returned for correction (Edit & Reapply).
     Never once SAP has a customer for it. The server checks the same (saveRequestInSap). */
  const canEditRequest = (r) =>
    Boolean(r) &&
    canResubmit &&
    can(user, "customerRequestSubmit") &&
    !r.sapCustomer &&
    // A customer's own request (Customer Central) is corrected by the customer, never edited here.
    !r.stage &&
    (r.status === "Pending" || (["Returned", "Reversed"].includes(r.status) && r.createdBy === user.username));
  const rows = useMemo(
    () => [...requests.map(toRow), ...(portalApps || []).map((a) => toPortalRow(a, !!portalRoleFor(a)))],
    [requests, portalApps, maker, checker],
  );
  // A customer's own request (stage, from its PortalStatus) waits for the maker first, then the checker.
  const waitsForMe = (q) => !q.stage || (q.stage === "checker" ? canAct : q.stage === "maker" && maker);
  const pending = (r) => (r.isPortal ? r.mine : r.status === "Pending" && waitsForMe(r.request));
  // A request is decided by a checker (in bulk too); a portal application by whoever it waits for. The maker's step on a
  // customer's own request is taken one at a time, in its dialog.
  const selectableRow = (r) => pending(r) && (r.isPortal || (canAct && r.request.stage !== "maker"));
  const options = useMemo(
    () =>
      Object.fromEntries(
        FILTERS.map((f) => [
          f.key,
          [...new Set(rows.map((r) => r[f.key]).filter(Boolean))].sort((a, b) =>
            a.localeCompare(b),
          ),
        ]),
      ),
    [rows],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rows.filter(
      (r) =>
        inStatusTab(tab, r.status) &&
        FILTERS.every((f) => !filters[f.key] || r[f.key] === filters[f.key]) &&
        (!q ||
          SEARCH_KEYS.some((k) =>
            String(r[k] ?? r.request[k] ?? "")
              .toLowerCase()
              .includes(q),
          )),
    );
    return sortRows(list, COLUMNS, { ...layoutControl.layout, subtotals: [] });
  }, [rows, tab, search, filters, JSON.stringify(layoutControl.layout.sort)]);

  const pages = Math.max(1, Math.ceil(visible.length / size));
  const current = Math.min(page, pages - 1);
  const shown = visible.slice(current * size, (current + 1) * size);
  const hasCriteria = Boolean(
    search || sort || Object.values(filters).some(Boolean),
  );
  const selectable = shown.filter(selectableRow).map((r) => r.id);
  const allSelected =
    selectable.length > 0 && selectable.every((id) => selected.has(id));
  const someSelected = selectable.some((id) => selected.has(id));
  const selectedIds = [...selected].filter((id) =>
    rows.some((r) => r.id === id && selectableRow(r)),
  );
  // Every selected portal application is a maker's submission: the button then says Submit.
  const submitting = selectedIds.length > 0 && selectedIds.every((id) => rows.find((r) => r.id === id)?.role === "maker");

  const toggle = (id) =>
    setSelected((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const toggleSortKey = (key) => layoutControl.sortBy(key);
  const reset = () => {
    setSearch("");
    setFilters({});
    layoutControl.apply({ ...layoutControl.layout, sort: [] });
    setPage(0);
  };

  /* Approves each id in turn through the LAS command (it emails the customer and the maker),
     stopping at the first refusal. */
  async function approve(ids) {
    setBusy(true);
    setError("");
    const done = [],
      warnings = [];
    try {
      for (const id of ids) {
        const row = rows.find((x) => x.id === id);
        if (row?.isPortal) {
          // A portal application: the maker submits it, the checker approves it (as its dialog does).
          done.push(await actOnPortalApplication(row.portalId, { role: row.role, action: row.role === "maker" ? "submit" : "approve" }));
          continue;
        }
        const r = await runCommand("customerRequestApprove", { id });
        done.push(r);
        if (r.warning) warnings.push(r.warning);
      }
      // The outcome and SAP's customer number only; a failed email beside it, in red.
      const portalOnly = ids.every((id) => rows.find((x) => x.id === id)?.isPortal);
      if (portalOnly) {
        const first = rows.find((x) => x.id === ids[0]);
        const what = first.role === "maker" ? "submitted for the checker's approval" : "approved";
        setNotice(ids.length > 1 ? `${ids.length} portal applications ${what}.` : `${first.name} was ${what}.`);
      } else {
        const sapNos = done.map((r) => r.sapCustomer).filter(Boolean);
        setNotice(
          ids.length > 1
            ? `Successfully created — Customer No. ${sapNos.join(", ")}`
            : done[0].message,
        );
      }
      if (warnings.length) setError(warnings.join(" "));
      setSelected(new Set());
      return true;
    } catch (e) {
      setError(
        ids.length > 1 && done.length
          ? `${done.length} of ${ids.length} approved; the next one failed: ${e.message}`
          : e.message,
      );
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }

  /* Rejects each request in turn (the customer is emailed the reason). */
  async function reject(ids, reason) {
    setBusy(true);
    setActionError("");
    let done = 0;
    try {
      let last;
      for (const id of ids) {
        const row = rows.find((x) => x.id === id);
        last = row?.isPortal
          ? await actOnPortalApplication(row.portalId, { role: row.role, action: "reject", remark: reason })
          : await runCommand("customerRequestReject", { id, reason });
        done += 1;
      }
      setNotice(
        ids.length > 1
          ? `${ids.length} applications rejected. The customers have been emailed the reason.`
          : last?.message || "Application rejected.",
      );
      setSelected(new Set());
      return true;
    } catch (e) {
      setActionError(
        ids.length > 1 && done
          ? `${done} of ${ids.length} rejected; the next one failed: ${e.message}`
          : e.message,
      );
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }

  /* Sends one request back a step with the remarks: the checker's to the maker, or the maker's to the customer
     (to: "customer", a customer's own request; SAP logs every pushback as a return round). */
  async function returnForCorrection(id, { items, remarks }, to = "maker") {
    setBusy(true);
    setActionError("");
    try {
      const r = await runCommand(to === "customer" ? "customerRequestReturnToCustomer" : "customerRequestReturn", {
        id,
        items,
        remarks,
      });
      setNotice(r.message);
      return true;
    } catch (e) {
      setActionError(e.message);
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }

  /* The maker's Send to checker on a customer's own request. */
  async function forward(id) {
    setBusy(true);
    setError("");
    try {
      const r = await runCommand("customerRequestForward", { id });
      setNotice(r.message);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }

  /* Reverses one approved request (SAP status 04). */
  async function reverseApproval(id, reason) {
    setBusy(true);
    setActionError("");
    try {
      const r = await runCommand("customerRequestReverse", { id, reason });
      setNotice(r.message);
      return true;
    } catch (e) {
      setActionError(e.message);
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  }

  const empty =
    visible.length === 0 && (hasCriteria || rows.length > 0)
      ? hasCriteria
        ? [
            "No matching customers",
            "Nothing matches your search and filters right now. Try adjusting them, or use Reset to start over.",
          ]
        : tab === "pending"
          ? [
              "Nothing needs review",
              "You're all caught up — nothing is waiting for approval right now.",
            ]
          : tab === "rejected"
            ? [
                "No rejected customers",
                "Customers rejected by a checker will show up here.",
              ]
            : tab === "reversed"
              ? [
                  "No reversed customers",
                  "Requests returned to a maker for correction, and approvals a checker reverses, will show up here.",
                ]
              : [
                  "No approved customers",
                  "Customers you approve will show up here.",
                ]
      : [
          "No customers yet",
          "Customer requests a maker sends for approval will show up here.",
        ];

  return (
    <div
      className={
        "cq" +
        (layoutControl.layout.density === "comfortable"
          ? " layout-comfortable"
          : "")
      }
    >
      {store?.error && (
        <div className="cq-banner-wrap nopad">
          <div className="cq-banner" role="alert">
            <AlertCircle size={16} />
            <div>
              The customer requests could not be loaded from SAP: {store.error}
            </div>
            <button type="button" className="cq-retry" onClick={() => reload()}>
              Retry
            </button>
          </div>
        </div>
      )}
      {store?.truncated && (
        <p className="cq-truncated">
          Showing the latest {requests.length} of {store.count} customer
          requests.
        </p>
      )}
      <section className="cq-panel">

        <div className="cq-status-tabs">
          <div className="cq-status-row">
            <StatusTabs
              keys={tabs}
              active={tab}
              onSelect={(key) => {
                setTab(key);
                setPage(0);
                setSelected(new Set());
              }}
              count={(key) =>
                rows.filter((r) => inStatusTab(key, r.status)).length
              }
            />
            {canSelect && (tab === "pending" || tab === "all") && (
              <div className="cq-panel-actions">
                <button
                  type="button"
                  className="cq-button primary"
                  disabled={selectedIds.length === 0 || busy}
                  onClick={() => approve(selectedIds)}
                >
                  {busy ? (
                    <>
                      <Loader /> Approving…
                    </>
                  ) : selectedIds.length ? (
                    `${submitting ? "Submit" : "Approve"} (${selectedIds.length})`
                  ) : (
                    "Approve"
                  )}
                </button>
                {canReject && (
                  <button
                    type="button"
                    className="cq-button danger-outline"
                    disabled={selectedIds.length === 0 || busy}
                    onClick={() => {
                      setActionError("");
                      setRejecting(selectedIds.map((id) => rows.find((r) => r.id === id)));
                    }}
                  >
                    <XCircle size={14} /> {selectedIds.length ? `Reject (${selectedIds.length})` : "Reject"}
                  </button>
                )}
              </div>
            )}

          </div>
        </div>

        {error && (
          <div className="cq-banner-wrap">
            <div className="cq-banner" role="alert">
              <AlertCircle size={16} />
              <div>{error}</div>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setError("")}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        <div className="cq-toolbar">
          <label className="cq-search">
            <Search size={16} />
            <input
              aria-label="Search customers"
              placeholder="Search name, PAN, GSTIN, contact or city..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <div className="cq-filters">
            {FILTERS.map((f) => (
              <SearchSelect
                key={f.key}
                aria-label={`Filter by ${f.label}`}
                value={filters[f.key] ?? ""}
                onChange={(e) => {
                  setFilters((p) => ({ ...p, [f.key]: e.target.value }));
                  setPage(0);
                }}
              >
                <option value="">All {f.label}</option>
                {options[f.key].map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </SearchSelect>
            ))}
          </div>
          {/* The count at the left with the search; Layout and the buttons at the right, as
              every table (components/Table.jsx). */}
          <span className="cq-count">
            {visible.length} of {rows.length} Records
          </span>
          <div className="cq-toolbar-end">
            <LayoutToolbar control={layoutControl} grouping={false} units={false} inline />
            {hasCriteria && (
              <button
                type="button"
                className="cq-button ghost"
                title="Reset search, filters and sorting"
                onClick={reset}
              >
                <RotateCcw size={12} /> Reset
              </button>
            )}
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="cq-empty plain">
            <b>Nothing to review yet</b>
            <span>
              Customer requests a maker sends for approval will show up here.
            </span>
          </div>
        ) : (
          <>
            <div className="cq-table-wrap">
              <table className="cq-table">
                <thead>
                  <tr>
                    {canSelect && (
                      <th className="cq-select" style={{ width: "4%" }}>
                        <input
                          type="checkbox"
                          aria-label="Select all customers on this page"
                          checked={allSelected}
                          ref={(el) =>
                            el &&
                            (el.indeterminate = someSelected && !allSelected)
                          }
                          disabled={selectable.length === 0}
                          onChange={() =>
                            setSelected((s) => {
                              const next = new Set(s);
                              selectable.forEach((id) =>
                                allSelected ? next.delete(id) : next.add(id),
                              );
                              return next;
                            })
                          }
                        />
                      </th>
                    )}
                    {displayedColumns.map((c) => {
                      const active = sort?.key === c.key;
                      return (
                        <th
                          key={c.key}
                          style={{ width: c.width }}
                          aria-sort={
                            active
                              ? sort.direction === "asc"
                                ? "ascending"
                                : "descending"
                              : "none"
                          }
                        >
                          <button
                            type="button"
                            className={active ? "active" : ""}
                            onClick={() => toggleSortKey(c.key)}
                          >
                            {c.label}
                            <span aria-hidden>
                              {active
                                ? sort.direction === "asc"
                                  ? "↑"
                                  : "↓"
                                : "↕"}
                            </span>
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr>
                      <td
                        colSpan={displayedColumns.length + (canSelect ? 1 : 0)}
                        className="cq-empty-cell"
                      >
                        <div
                          className="cq-empty"
                          style={{ minHeight: size * 44 }}
                        >
                          <Illustration name={hasCriteria ? "search" : "onboarding"} size={104} />
                          <b>{empty[0]}</b>
                          <span>{empty[1]}</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {shown.map((r) => (
                        <tr
                          key={r.id}
                          className={selected.has(r.id) ? "selected" : ""}
                        >
                          {canSelect && (
                            <td className="cq-select">
                              {selectableRow(r) ? (
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${r.name}`}
                                  checked={selected.has(r.id)}
                                  onChange={() => toggle(r.id)}
                                />
                              ) : (
                                <span
                                  className={"cq-done " + statusTone(r.status)}
                                  title={statusText(r.status)}
                                >
                                  {r.status === "Rejected" ? (
                                    <XCircle size={17} />
                                  ) : r.status === "Returned" ? (
                                    <RotateCcw size={17} />
                                  ) : r.status === "Reversed" ? (
                                    <Undo2 size={17} />
                                  ) : (
                                    <CheckCircle2 size={17} />
                                  )}
                                </span>
                              )}
                            </td>
                          )}
                          {displayedColumns.map((c) => (
                            <td
                              key={c.key}
                              title={
                                c.key === "name" || c.key === "status"
                                  ? undefined
                                  : r[c.key] || undefined
                              }
                            >
                              {c.key === "name" ? (
                                <button
                                  type="button"
                                  className="cq-identity table-link"
                                  aria-label={`Open ${r.name}`}
                                  title={r.isPortal ? "Onboarded via Customer Portal" : "Onboarded via LAS Central"}
                                  onClick={() => setOpen(r.id)}
                                >
                                  <span className="cq-avatar" title={r.isPortal ? "Onboarded via Customer Portal" : "Onboarded via LAS Central"}>
                                    {r.isPortal ? <Globe aria-hidden="true" /> : <Building2 aria-hidden="true" />}
                                  </span>
                                  <span>{r.name}</span>
                                </button>
                              ) : c.key === "status" ? (
                                <StatusBadge value={r.status} />
                              ) : c.key === "sapCustomerText" ? (
                                // The Customer Id opens the request, as the name and the RAQ No. do
                                // (human, 2026-11-30); before SAP creates it, it says why there is none.
                                r.sapCustomer ? (
                                  <button
                                    type="button"
                                    className="cq-sapno table-link"
                                    aria-label={`Open customer ${r.sapCustomerText}`}
                                    onClick={() => setOpen(r.id)}
                                  >
                                    {r.sapCustomerText}
                                  </button>
                                ) : (
                                  <span className="cq-sapno pending">{r.sapCustomerText}</span>
                                )
                              ) : c.key === "id" ? (
                                // The Customer RAQ No. opens the request, as the name does.
                                <button
                                  type="button"
                                  className="cq-sapno table-link"
                                  aria-label={`Open request ${r.id}`}
                                  onClick={() => setOpen(r.id)}
                                >
                                  {r.id}
                                </button>
                              ) : (
                                r[c.key]
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              start={visible.length ? current * size + 1 : 0}
              end={Math.min((current + 1) * size, visible.length)}
              total={visible.length}
              page={current}
              pages={pages}
              size={size}
              onPage={setPage}
              onSize={(n) => {
                setSize(n);
                setPage(0);
              }}
            />
          </>
        )}
      </section>

      {open && rows.find((r) => r.id === open)?.isPortal && (
        <PortalApplicationDialog
          id={rows.find((r) => r.id === open).portalId}
          role={rows.find((r) => r.id === open).role}
          canCreateSap={checker}
          onDone={(r, action, to) => {
            const name = rows.find((x) => x.id === open)?.name || "The application";
            if (action === "sap") return setNotice(`${name}: SAP customer ${r.sapCustomer || ""} created.`);
            const what =
              action === "return"
                ? to === "maker"
                  ? "returned to the maker"
                  : "returned to the customer"
                : { submit: "submitted for the checker's approval", approve: "approved", reject: "rejected" }[action] || "updated";
            setNotice(`${name} was ${what}.`);
            setOpen(null);
            loadPortal();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open && !rows.find((r) => r.id === open)?.isPortal && (
        <CustomerRequestDialog
          request={requests.find((r) => r.id === open)}
          canAct={canAct}
          // A maker (or admin) changes a request's documents; the server checks the role and the lock.
          canChangeDocuments={can(user, "documentAdd")}
          canEdit={canEditRequest(requests.find((r) => r.id === open))}
          pending={busy}
          error={error}
          onApprove={async () => {
            if (await approve([open])) setOpen(null);
          }}
          onReject={
            canReject
              ? () => {
                  setActionError("");
                  setRejecting([requests.find((r) => r.id === open)]);
                }
              : undefined
          }
          onReverse={
            canReverse
              ? () => {
                  setActionError("");
                  setReversing(requests.find((r) => r.id === open));
                }
              : undefined
          }
          onReturn={
            canReturn
              ? () => {
                  setActionError("");
                  setReturning({ request: requests.find((r) => r.id === open), to: "maker" });
                }
              : undefined
          }
          isMaker={maker}
          onForward={async () => {
            if (await forward(open)) setOpen(null);
          }}
          onReturnToCustomer={() => {
            setActionError("");
            setReturning({ request: requests.find((r) => r.id === open), to: "customer" });
          }}
          onEdit={() => {
            setEditing(requests.find((r) => r.id === open));
            setOpen(null);
          }}
          onClose={() => {
            setOpen(null);
            setError("");
          }}
        />
      )}
      {rejecting && (
        <RejectDialog
          requests={rejecting}
          pending={busy}
          error={actionError}
          onConfirm={async (reason) => {
            if (
              await reject(
                rejecting.map((r) => r.id),
                reason,
              )
            ) {
              setRejecting(null);
              setOpen(null);
            }
          }}
          onClose={() => setRejecting(null)}
        />
      )}
      {returning && (
        <ReturnDialog
          request={returning.request}
          to={returning.to}
          pending={busy}
          error={actionError}
          onConfirm={async (details) => {
            if (await returnForCorrection(returning.request.id, details, returning.to)) {
              setReturning(null);
              setOpen(null);
            }
          }}
          onClose={() => setReturning(null)}
        />
      )}
      {reversing && (
        <ReverseDialog
          request={reversing}
          pending={busy}
          error={actionError}
          onConfirm={async (reason) => {
            if (await reverseApproval(reversing.id, reason)) {
              setReversing(null);
              setOpen(null);
            }
          }}
          onClose={() => setReversing(null)}
        />
      )}
      {editing && (
        <VendorRequestScreen
          request={editing}
          // Saved or reapplied, the request is Pending: the queue opens on that tab.
          onSent={() => setTab("pending")}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
