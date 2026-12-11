/*
 * URL settings: the addresses LAS calls, kept in SAP (human, 2026-12-11). Three sections:
 *   Overview           the status of the read from SAP, with a disclaimer about changes (read only)
 *   OData services     ZFS_LAS_WEB_URLM: the addresses of the SAP OData services
 *   External APIs      ZFS_LAS_WEB_EAPI: identity checks, market prices, e-mail, WhatsApp, shared services
 * Only the address can be changed. The company and the API name are SAP's keys and are shown as they are.
 */
import React, { useEffect, useState } from "react";
import { getSapConnection, getUrlConfig, reloadUrlConfig, saveUrlAddress } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";

const SECTIONS = [
  { id: "urlm", title: "OData services", table: "ZFS_LAS_WEB_URLM", note: "The SAP OData services LAS calls." },
  {
    id: "eapi",
    title: "External APIs",
    table: "ZFS_LAS_WEB_EAPI",
    note: "Third-party and shared services: identity checks, market prices, e-mail and WhatsApp.",
  },
];

/* The sub-pages: the overview, then one per SAP address table. */
const SUB_PAGES = [
  { id: "overview", label: "Overview" },
  { id: "urlm", label: "OData services" },
  { id: "eapi", label: "External APIs" },
];

const DISCLAIMER =
  "Changing an address here writes it to SAP, and every user of LAS starts using the new address after the save " +
  "(after Reload addresses on other servers). A wrong address stops the screens that call it until it is corrected. " +
  "Check the address with SAP's team before you save it.";

function Detail({ label, value }) {
  return (
    <div className="url-detail">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function OverviewSection({ cfg, mode, admin, busy, onReload }) {
  const rows = cfg?.rows || [];
  const count = (id) => rows.filter((r) => r.table === id).length;
  const loaded = cfg?.loaded ? "Connected" : "Not established";
  return (
    <Panel
      title="Overview"
      subtitle="Status of the read from SAP"
      action={
        admin && (
          <Button secondary small loading={busy} onClick={onReload}>
            {busy ? "Reloading…" : "Reload addresses"}
          </Button>
        )
      }
    >
      <div className="url-details">
        <Detail label="Connection to SAP" value={loaded} />
        <Detail label="Connection mode" value={mode || "—"} />
        <Detail label="Read from SAP at" value={cfg?.loadedAt ? new Date(cfg.loadedAt).toLocaleString() : "—"} />
        <Detail label="OData addresses" value={count("urlm")} />
        <Detail label="External addresses" value={count("eapi")} />
        <Detail label="Tables" value="ZFS_LAS_WEB_URLM, ZFS_LAS_WEB_EAPI" />
        {!cfg?.loaded && <Detail label="Attempts so far" value={cfg?.attempts ?? 0} />}
        {!cfg?.loaded && <Detail label="Next try in" value={`${cfg?.retryInSeconds ?? 0} s`} />}
      </div>
      {cfg?.error && (
        <p className="error" role="alert">
          {cfg.error}
        </p>
      )}
      <p className="url-disclaimer" role="note">
        <strong>Disclaimer.</strong> {DISCLAIMER}
      </p>
    </Panel>
  );
}

function AddressSection({ section, rows, admin, onSaved }) {
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const rowId = (row) => `${row.group}|${row.key}`;
  const save = async (row) => {
    const id = rowId(row);
    setBusy(id);
    setError("");
    try {
      await saveUrlAddress({ table: section.id, group: row.group, key: row.key, url: drafts[id] });
      setDrafts((d) => {
        const next = { ...d };
        delete next[id];
        return next;
      });
      await onSaved();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <Panel title={section.title} subtitle={`${section.table} · ${rows.length} addresses`}>
      <p className="muted">{section.note}</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="table-scroll">
        <table className="plain-table url-table">
          <thead>
            <tr>
              <th>Company</th>
              <th>API name</th>
              <th>Address</th>
              <th>Description</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const id = rowId(row);
              const value = drafts[id] ?? row.url;
              const changed = value !== row.url;
              return (
                <tr key={id}>
                  <td>{row.group}</td>
                  <td>
                    <code>{row.key}</code>
                  </td>
                  <td>
                    <input
                      aria-label={`Address of ${row.key}`}
                      value={value}
                      disabled={!admin || busy === id}
                      onChange={(e) => setDrafts((d) => ({ ...d, [id]: e.target.value }))}
                    />
                  </td>
                  <td>{row.description}</td>
                  <td>
                    {admin && changed && (
                      <Button small loading={busy === id} onClick={() => save(row)}>
                        Save
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function UrlSettingsPage() {
  const { admin } = useWorkspace();
  const [cfg, setCfg] = useState(null);
  const [mode, setMode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => getUrlConfig().then(setCfg, (e) => setError(e.message || String(e)));
  useEffect(() => {
    load();
    getSapConnection().then((c) => setMode(c?.mode || ""), () => setMode(""));
  }, []);
  const reload = async () => {
    setBusy(true);
    try {
      setCfg(await reloadUrlConfig());
      setError("");
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  const [page, setPage] = useState("overview");
  const rows = cfg?.rows || [];
  const section = SECTIONS.find((s) => s.id === page);
  return (
    <div className="settings-page url-page">
      <nav className="url-subnav" role="tablist" aria-label="URL settings sections">
        {SUB_PAGES.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={page === p.id}
            className={"url-subnav-tab" + (page === p.id ? " active" : "")}
            onClick={() => setPage(p.id)}
          >
            {p.label}
          </button>
        ))}
      </nav>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {page === "overview" && <OverviewSection cfg={cfg} mode={mode} admin={admin} busy={busy} onReload={reload} />}
      {section && (
        <AddressSection key={section.id} section={section} rows={rows.filter((r) => r.table === section.id)} admin={admin} onSaved={load} />
      )}
    </div>
  );
}
