/*
 * Settings & integrations: the lending policy, the external services and the SAP product
 * mapping, as one collage of tiles (human, 2026-10-29: "too much blank spaces … something
 * different like the collage type"). Each tile is as large as what it holds and the grid
 * packs them with no holes (pages.css, .settings-bento), four across on a wide screen:
 *
 *   Lending policy          2 wide    the four LTVs as figures; the admin's Edit policy
 *   Margin rules            1 × 2     maintenance buffer, cure bands, cure fallback
 *   Limits                  1 × 2     concentration caps, Group 1 threshold, penal spread
 *   Operations              2 wide    interest basis, principal allocation, price
 *                                     freshness, lender demat
 *   Integration readiness   2 wide    one chip per service with its status
 *   SAP product mapping     2 wide    the product table
 */
import React, { useEffect, useState } from "react";
import { getUrlConfig, reloadUrlConfig } from "../api/endpoints.js";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { nf } from "../forms/fields.js";
import { money } from "../utils/format.js";
import { alphaOut } from "../utils/sapNumber.js";
import { SapConnectionPanel } from "../sap/SapConnectionPanel.jsx";

/* The external services: what each covers and how far it is connected. */
const SERVICES = [
  ["SAP S/4HANA", "Business partners, loan contracts & accounting", "Live"],
  ["NSDL / CDSL", "Pledge confirmation, invocation & release", "Not connected"],
  ["FS DataBridge", "NSE prices and AMFI NAV valuations", "Manual sample prices"],
  [
    "Posidex / CCC",
    "Customer deduplication & common customer code",
    "Local dedupe only",
  ],
  ["KYC verification", "PAN, GST, TAN and LEI validation", "Document review"],
  [
    "DocuSign & DMS",
    "Signed agreements & document management",
    "Local references",
  ],
  [
    "Email gateway",
    "Margin calls, expiry and broker instructions",
    "Drafts only",
  ],
  [
    "Payments & brokers",
    "Disbursement, refunds and sale realization",
    "Not connected",
  ],
];

/* A tile's label / value pairs, each with an optional short line under its value (the
   edit form's own hint, so a figure is read the way the policy applies it). */
const Facts = ({ items, className = "" }) => (
  <dl className={"bento-facts" + (className ? " " + className : "")}>
    {items.map(([label, value, note]) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>
          {value}
          {note && <small>{note}</small>}
        </dd>
      </div>
    ))}
  </dl>
);

/* The SAP URL master: the addresses the server calls, with a status line and a table of rows.
   Only an admin (the settingsSave check, `admin`) sees Reload; everyone may see the status. */
function AddressesPanel() {
  const { admin } = useWorkspace();
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    getUrlConfig().then(setCfg, (e) => setError(e.message || String(e)));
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
  const shown = error || cfg?.error || "";
  return (
    <Panel
      className="bento-wide"
      title="Addresses (SAP URL master)"
      subtitle="The addresses the LAS server calls"
      action={
        admin && (
          <Button secondary small loading={busy} onClick={reload}>
            {busy ? "Reloading…" : "Reload addresses"}
          </Button>
        )
      }
    >
      {cfg && (
        <p className="muted">
          Read from SAP at {cfg.loadedAt ? new Date(cfg.loadedAt).toLocaleString() : "—"} · {cfg.count ?? 0} addresses
        </p>
      )}
      {shown && (
        <p className="error" role="alert">
          {shown}
        </p>
      )}
      {cfg?.rows?.length > 0 && (
        <Table
          cols={[
            { key: "group", label: "Group" },
            { key: "key", label: "Key" },
            { key: "url", label: "Address" },
            { key: "description", label: "Description" },
          ]}
          rows={cfg.rows}
          name="Addresses"
        />
      )}
    </Panel>
  );
}

export function SettingsPage() {
  const { admin, data, form } = useWorkspace();
  const s = data.settings;
  /* The last band is a catch-all with a nominal ceiling, so it reads as "above the
     previous band" rather than as a literal 999%. */
  const bands = s.marginBands.map((b, i, all) =>
    i === all.length - 1
      ? `over ${all[i - 1]?.upto ?? 0}% → ${b.days}d`
      : `to ${b.upto}% → ${b.days}d`,
  );
  return (
    <div className="settings-page">
      <div className="settings-bento">
        <Panel
          className="bento-wide"
          title="Lending policy"
          subtitle="Loan-to-value by security type"
          action={
            admin && (
              <Button
                onClick={() =>
                  form(
                    "Edit lending policy",
                    "settingsSave",
                    [
                      nf("company", "Company"),
                      nf("equityLtv", "Equity LTV (%)", { type: "number" }),
                      nf("equityMfLtv", "Equity MF LTV (%)", {
                        type: "number",
                      }),
                      nf("debtLtv", "Debt MF LTV (%)", { type: "number" }),
                      nf("insuranceLtv", "Insurance lending value (%)", {
                        type: "number",
                      }),
                      nf("priceMaxAge", "Maximum price age (days)", {
                        type: "number",
                      }),
                      nf("marginDays", "Margin cure fallback (working days)", {
                        type: "number",
                        hint: "Used only when no cure band matches.",
                      }),
                      nf(
                        "maintenanceBuffer",
                        "Maintenance buffer (+% points)",
                        {
                          type: "number",
                          hint: "Added to each LTV to set the level at which a facility is called. Drawing stops at the LTV; the call comes at the LTV plus this.",
                        },
                      ),
                      nf("marginBands", "Cure bands (severity%:days)", {
                        hint: "Shortfall as a share of the maintenance value, smallest first.",
                        placeholder: "e.g. 2:7, 5:5, 10:3, 999:1",
                      }),
                      nf("concentrationLimit", "Single security cap (%)", {
                        type: "number",
                        hint: "Share of a pool's market value one security may cover. 100 disables the cap.",
                      }),
                      nf("issuerConcentrationLimit", "Single issuer cap (%)", {
                        type: "number",
                        hint: "Cannot be tighter than the single security cap.",
                      }),
                      nf("penalRate", "Penal spread (+% p.a.)", {
                        type: "number",
                        hint: "Added to the contract rate for each day a facility is in default.",
                      }),
                      nf("group1Threshold", "Group 1 threshold (₹)", {
                        type: "number",
                        hint: "Above this sanction, only SEBI Group 1 shares carry cover.",
                      }),
                      nf("bounceCharge", "Mandate return charge (₹)", {
                        type: "number",
                      }),
                      nf("allocation", "Principal allocation", {
                        options: ["FIFO", "Proportional"],
                      }),
                      nf("lenderDemat", "Lender demat account"),
                      nf("holidays", "Holiday dates (comma separated)", {
                        required: false,
                      }),
                    ],
                    {
                      ...data.settings,
                      holidays: data.settings.holidays.join(","),
                      marginBands: data.settings.marginBands
                        .map((b) => `${b.upto}:${b.days}`)
                        .join(", "),
                    },
                  )
                }
              >
                Edit policy
              </Button>
            )
          }
        >
          {/* The four LTVs as figures, each with a bar of how much of a rupee of that
              collateral may be drawn. */}
          <dl className="bento-ltv">
            {[
              ["Equity shares", s.equityLtv, "LTV"],
              ["Equity mutual funds", s.equityMfLtv, "LTV"],
              ["Debt mutual funds", s.debtLtv, "LTV"],
              ["Insurance", s.insuranceLtv, "of surrender value"],
            ].map(([label, pct, of]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <b>{pct}%</b> <small>{of}</small>
                  <i
                    className="bento-meter"
                    aria-hidden="true"
                    style={{
                      "--pct": `${Math.min(100, Math.max(0, Number(pct) || 0))}%`,
                    }}
                  />
                </dd>
              </div>
            ))}
          </dl>
        </Panel>

        <Panel className="bento-tall" title="Margin rules">
          <Facts
            items={[
              [
                "Maintenance buffer",
                `+${s.maintenanceBuffer} points over LTV`,
                "A facility is called at its LTV plus this.",
              ],
              [
                "Cure bands",
                <ul className="bento-bands">
                  {bands.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>,
                "Shortfall as a share of the maintenance value.",
              ],
              [
                "Margin cure fallback",
                `${s.marginDays} working days`,
                "Used only when no cure band matches.",
              ],
            ]}
          />
        </Panel>

        <Panel className="bento-tall" title="Limits">
          <Facts
            items={[
              [
                "Concentration caps",
                s.concentrationLimit >= 100
                  ? "Not applied"
                  : `${s.concentrationLimit}% security · ${s.issuerConcentrationLimit}% issuer`,
                "Share of a pool's market value one security or issuer may cover.",
              ],
              [
                "Group 1 threshold",
                money(s.group1Threshold),
                "Above this sanction, only SEBI Group 1 shares carry cover.",
              ],
              [
                "Penal spread",
                `+${s.penalRate}% p.a.`,
                "Added to the contract rate for each day in default.",
              ],
            ]}
          />
        </Panel>

        <Panel className="bento-wide" title="Operations">
          <Facts
            className="across"
            items={[
              ["Interest basis", "Actual / " + s.dayBasis],
              ["Principal allocation", s.allocation],
              ["Price freshness", s.priceMaxAge + " calendar days"],
              [
                "Lender demat",
                s.lenderDemat ? (
                  alphaOut(s.lenderDemat)
                ) : (
                  <span className="bento-unset">Not set</span>
                ),
              ],
            ]}
          />
        </Panel>

        {/* The SAP local relay and the user's own SAP sign-in (human, 2026-11-12). */}
        <SapConnectionPanel />

        <AddressesPanel />

        <Panel
          className="bento-wide"
          title="Integration readiness"
          subtitle="Connected banking, depository and core-ledger services"
        >
          {/* One chip per service: its name and status, what it covers under them. */}
          <ul className="bento-services">
            {SERVICES.map(([service, covers, status]) => (
              <li key={service}>
                <b>{service}</b>
                <Badge>{status}</Badge>
                <small>{covers}</small>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel
          className="bento-wide"
          title="SAP product mapping"
          subtitle="Product and flow types mapped to the core ledger"
        >
          <Table
            cols={[
              { key: "id", label: "LAS product" },
              { key: "name", label: "Description" },
              { key: "sap", label: "Configured SAP product" },
              { key: "referenceSap", label: "Reference SAP product" },
              {
                key: "rate",
                label: "Default annual rate",
                render: (r) => r.rate + "%",
              },
            ]}
            rows={data.products}
            name="Product mappings"
          />
        </Panel>
      </div>
    </div>
  );
}
