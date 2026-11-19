/*
 * A list read from the Customer Onboarding portal, laid out as Portal applications
 * (PortalApplications.jsx, styles/customerQueue.css .cq): the status tabs (components/Tabs.jsx),
 * a search, the table layout toolbar, Refresh, and a table whose first column opens the record.
 * Shared by Portal loan applications (Applications & sanctions) and Portal change requests
 * (Customer onboarding).
 *
 *   layoutKey    the table layout's saved name (TableLayouts.jsx)
 *   columns      [{ key, label, width }], the first one the record's name (opens it)
 *   rows         the records (null while loading); `error` the reason they could not be read
 *   statusOf(r)  the record's status in the tabs' words: Pending | Approved | Returned | Rejected | other (All only)
 *   cell(r, key) what a cell shows (undefined: the value itself)
 *   nameOf(r)    the record's name, for its open button ("Open <name>")
 *   onOpen(r)    open the record
 *   empty        { [tab]: [title, text] }
 */
import React, { useMemo, useState } from "react";
import { AlertCircle, RefreshCw, Search } from "lucide-react";
import { Illustration } from "../../components/Illustration.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { STATUS_TABS, StatusTabs, inStatusTab } from "../../components/Tabs.jsx";
import { LayoutToolbar, useTableLayout } from "../../components/TableLayouts.jsx";
import { sortRows } from "../../tables/layout.js";
import { initials } from "./cqShared.jsx";
import "../../styles/portalReview.css";

export function PortalQueue({
  layoutKey,
  columns,
  rows,
  error,
  loading,
  onReload,
  statusOf,
  cell,
  nameOf,
  onOpen,
  searchKeys,
  searchLabel,
  searchPlaceholder,
  what,
  empty,
}) {
  const layoutControl = useTableLayout(layoutKey, columns);
  const displayedColumns = layoutControl.shown;
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const inTab = (key) => (rows || []).filter((r) => inStatusTab(key, statusOf(r)));
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortRows(
      inTab(tab).filter((r) => !q || searchKeys.some((k) => String(r[k] ?? "").toLowerCase().includes(q))),
      columns,
      { ...layoutControl.layout, subtotals: [] },
    );
  }, [rows, search, tab, JSON.stringify(layoutControl.layout.sort)]);

  return (
    <div className={"cq" + (layoutControl.layout.density === "comfortable" ? " layout-comfortable" : "")}>
      <section className="cq-panel">
        <div className="cq-status-tabs">
          <StatusTabs keys={STATUS_TABS.map(([key]) => key)} active={tab} onSelect={setTab} count={(key) => inTab(key).length} />
        </div>

        {error && (
          <div className="cq-banner-wrap">
            <div className="cq-banner" role="alert">
              <AlertCircle size={16} />
              <div>
                The {what} could not be loaded: {error}
              </div>
              <button type="button" className="cq-retry" onClick={onReload}>
                Retry
              </button>
            </div>
          </div>
        )}

        <div className="cq-toolbar">
          <label className="cq-search">
            <Search size={16} />
            <input aria-label={searchLabel} placeholder={searchPlaceholder} value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <span className="cq-count">
            {visible.length} of {inTab(tab).length} Records
          </span>
          <div className="cq-toolbar-end">
            <LayoutToolbar control={layoutControl} grouping={false} units={false} inline />
            <button type="button" className="cq-button ghost" disabled={loading} onClick={onReload} title="Read the list from the portal again">
              {loading ? <Loader /> : <RefreshCw size={13} />} Refresh
            </button>
          </div>
        </div>

        {rows === null ? (
          !error && (
            <Skeleton variant="table" rows={6} cols={6} label={`Loading the ${what} from the portal`} />
          )
        ) : (
          <div className="cq-table-wrap">
            <table className="cq-table">
              <thead>
                <tr>
                  {displayedColumns.map((c) => (
                    <th key={c.key} style={{ width: c.width }}>
                      <button type="button" onClick={() => layoutControl.sortBy(c.key)}>
                        {c.label}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={displayedColumns.length} className="cq-empty-cell">
                      <div className="cq-empty">
                        <Illustration name={search ? "search" : "onboarding"} size={104} />
                        <b>{search ? "No matching records" : (empty[tab] || empty.all)[0]}</b>
                        <span>{search ? "Nothing matches your search." : (empty[tab] || empty.all)[1]}</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  visible.map((r) => (
                    <tr key={r.id}>
                      {displayedColumns.map((c, i) => {
                        const shown = cell(r, c.key);
                        return (
                          <td key={c.key} title={i === 0 || typeof shown === "object" ? undefined : String(shown ?? r[c.key] ?? "") || undefined}>
                            {i === 0 ? (
                              <button type="button" className="cq-identity table-link" aria-label={`Open ${nameOf(r)}`} onClick={() => onOpen(r)}>
                                <span className="cq-avatar">{initials(nameOf(r) || "?")}</span>
                                <span>{nameOf(r)}</span>
                                {shown}
                              </button>
                            ) : shown !== undefined ? (
                              shown
                            ) : (
                              r[c.key]
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
