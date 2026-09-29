/*
 * Settings & integrations: lending policy, external services and the danger zone.
 */
import React from "react";
import { Building2, Trash2 } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { nf } from "../forms/fields.js";
import { money } from "../utils/format.js";
export function SettingsPage() {
  const { admin, data, form, setModal } = useWorkspace();
  return (
    <>
      <Panel
        title="Lending policy"
        subtitle="Workbook defaults, maintained by an administrator"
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
                      hint: "Shortfall as a share of the maintenance value, smallest first. Example 2:7, 5:5, 10:3, 999:1.",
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
        <div className="settings-grid">
          {[
            ["Equity shares", data.settings.equityLtv + "% LTV"],
            ["Equity mutual funds", data.settings.equityMfLtv + "% LTV"],
            ["Debt mutual funds", data.settings.debtLtv + "% LTV"],
            ["Insurance", data.settings.insuranceLtv + "% surrender value"],
            ["Interest basis", "Actual / " + data.settings.dayBasis],
            ["Principal allocation", data.settings.allocation],
            [
              "Maintenance buffer",
              "+" + data.settings.maintenanceBuffer + " points over LTV",
            ],
            [
              "Cure bands",
              /* The last band is a catch-all with a nominal ceiling, so it reads as
                 "above the previous band" rather than as a literal 999%. */
              data.settings.marginBands
                .map((b, i, all) =>
                  i === all.length - 1
                    ? `over ${all[i - 1]?.upto ?? 0}% → ${b.days}d`
                    : `to ${b.upto}% → ${b.days}d`,
                )
                .join(" · "),
            ],
            [
              "Concentration cap",
              data.settings.concentrationLimit >= 100
                ? "Not applied"
                : `${data.settings.concentrationLimit}% security · ${data.settings.issuerConcentrationLimit}% issuer`,
            ],
            ["Penal spread", "+" + data.settings.penalRate + "% p.a."],
            ["Group 1 threshold", money(data.settings.group1Threshold)],
            ["Price freshness", data.settings.priceMaxAge + " calendar days"],
            ["Lender demat", data.settings.lenderDemat],
          ].map(([a, b]) => (
            <div key={a}>
              <small>{a}</small>
              <b>{b}</b>
            </div>
          ))}
        </div>
      </Panel>
      <Panel
        title="Integration readiness"
        subtitle="Local simulation adapters; provider credentials and API contracts are required for live operation"
      >
        <div className="integration-grid">
          {[
            [
              "SAP S/4HANA",
              "Business partners, loan contracts & accounting",
              data.mode === "live"
                ? "Live · business partner API"
                : "Simulation",
            ],
            [
              "NSDL / CDSL",
              "Pledge confirmation, invocation & release",
              "Manual simulation",
            ],
            [
              "FS DataBridge",
              "NSE prices and AMFI NAV valuations",
              "Manual sample prices",
            ],
            [
              "Posidex / CCC",
              "Customer deduplication & common customer code",
              "Local dedupe only",
            ],
            [
              "KYC verification",
              "PAN, GST, TAN and LEI validation",
              "Document review",
            ],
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
              "Simulation",
            ],
          ].map(([a, b, c]) => (
            <div className="integration" key={a}>
              <div>
                <Building2 size={20} />
                <Badge>{c}</Badge>
              </div>
              <h3>{a}</h3>
              <p>{b}</p>
            </div>
          ))}
        </div>
      </Panel>
      <Panel
        title="SAP product mapping"
        subtitle="Customizing worksheet used as the initial reference"
      >
        <Table
          cols={[
            { key: "id", label: "LAS product" },
            { key: "name", label: "Description" },
            { key: "sap", label: "Configured SAP product" },
            { key: "referenceSap", label: "Sheet4 alternative" },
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
      {admin && (
        <Panel
          title="Danger zone"
          subtitle="Administrator only"
          className="danger-panel"
        >
          <div className="danger-zone">
            <div>
              <b>Reset workspace data</b>
              <p>
                Clears every customer, application, pledge, loan, invoice,
                receipt, margin call, mandate, journal, notification and
                end-of-day run, so the workspace can be worked through from
                nothing. The master tables stay: loan products and their SAP
                product types, the securities master, the lending policy and
                the status tables. The audit trail is append-only and is kept,
                with the reset recorded in it.
              </p>
            </div>
            <Button danger onClick={() => setModal({ type: "reset" })}>
              <Trash2 size={15} />
              Reset workspace
            </Button>
          </div>
        </Panel>
      )}
    </>
  );
}
