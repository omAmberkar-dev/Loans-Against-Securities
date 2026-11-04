import React, { useEffect, useState } from "react";
import { getScenario } from "../api/endpoints.js";
import { compact, num } from "../utils/format.js";
import { Badge } from "./Badge.jsx";
import { Panel } from "./Panel.jsx";
import { Table } from "./Table.jsx";
import { facilityNoCol } from "../tables/facilityNo.jsx";
import { applicationId } from "../utils/display.js";
/*
 * Portfolio stress and concentration.
 *
 * The standing -10/-20/-30 scenarios arrive with the workspace snapshot so the panel
 * has something to show immediately; moving the slider asks the server for that exact
 * shock. The request is a plain GET against a pure function, so there is nothing to
 * roll back if the operator drags the slider around — but responses can still land out
 * of order, so each one carries the shock it answered and a late reply for a shock the
 * operator has already moved off is dropped rather than painted.
 */
export function StressPanel({
  concentration,
  scenarios,
  customerName,
  customerCodeOf,
  proposalOf = () => undefined,
  issuerOf,
}) {
  const [shock, setShock] = useState(-20);
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    getScenario(shock)
      .then((r) => current && setResult(r))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [shock]);
  const shown = result && result.shock === shock ? result : null;
  return (
    <>
      <Panel
        title="Portfolio stress"
        subtitle="What a uniform fall in every pledged price would do to the book"
      >
        <div className="stress-control">
          <label htmlFor="stress-shock">Price shock</label>
          <input
            id="stress-shock"
            type="range"
            min={-60}
            max={0}
            step={5}
            value={shock}
            onChange={(e) => setShock(Number(e.target.value))}
          />
          <b>{shock}%</b>
        </div>
        {failed ? (
          <div className="notice amber">
            The scenario could not be calculated. Refresh the workspace and try
            again.
          </div>
        ) : !shown ? (
          <p className="muted">Calculating…</p>
        ) : (
          <>
            <div className="stats three">
              {[
                ["Exposure at risk", compact(shown.exposure)],
                ["Total shortfall", compact(shown.shortfall)],
                [
                  "Facilities breached",
                  `${shown.breaches} · ${shown.newBreaches} newly`,
                ],
              ].map(([label, value]) => (
                <div className="stat" key={label}>
                  <div>
                    <span>{label}</span>
                  </div>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            <Table
              name={`Stress ${shock}%`}
              cols={[
                facilityNoCol(),
                { key: "applicationId", label: "Application ID", render: (r) => applicationId(r.applicationId), export: (r) => applicationId(r.applicationId) },
                {
                  key: "customerId",
                  label: "Customer",
                  render: (r) => customerName(r.id),
                },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "outstanding",
                  label: "Outstanding (₹)",
                  render: (r) => num(r.outstanding),
                },
                {
                  key: "maintenanceEligible",
                  label: "Maintenance value (₹)",
                  render: (r) => num(r.maintenanceEligible),
                },
                {
                  key: "ltv",
                  label: "Stressed LTV",
                  render: (r) => r.ltv + "%",
                },
                {
                  key: "shortfall",
                  label: "Shortfall (₹)",
                  render: (r) => (
                    <b className={r.shortfall ? "danger-text" : ""}>
                      {num(r.shortfall)}
                    </b>
                  ),
                },
                {
                  key: "cureDays",
                  label: "Cure window",
                  render: (r) =>
                    r.shortfall ? r.cureDays + " working days" : "—",
                },
                {
                  key: "newBreach",
                  label: "Outcome",
                  render: (r) => (
                    <Badge>
                      {r.newBreach
                        ? "New breach"
                        : r.shortfall
                          ? "Already breached"
                          : "Within cover"}
                    </Badge>
                  ),
                },
              ]}
              rows={shown.facilities.map((f) => ({
                ...f,
                customerCode: customerCodeOf(f.id),
                facilityNo: proposalOf(f.id)?.sanctionNo || "",
                applicationId: f.id,
              }))}
            />
          </>
        )}
        <p className="panel-note">
          A uniform shock is a screening tool, not a forecast: a real fall is
          never evenly spread, and a concentrated pool will move further than
          the book. Read it alongside the concentration below.
        </p>
      </Panel>
      <Panel
        title="Standing scenarios"
        subtitle="Portfolio impact under standard market shocks"
      >
        <Table
          name="Standing scenarios"
          cols={[
            { key: "shock", label: "Shock", render: (r) => r.shock + "%" },
            {
              key: "exposure",
              label: "Exposure (₹)",
              render: (r) => num(r.exposure),
            },
            {
              key: "market",
              label: "Collateral value (₹)",
              render: (r) => num(r.market),
            },
            {
              key: "shortfall",
              label: "Total shortfall (₹)",
              render: (r) => num(r.shortfall),
            },
            { key: "breaches", label: "Breached" },
            { key: "newBreaches", label: "Newly breached" },
          ]}
          rows={scenarios.map((sc) => ({ ...sc, id: String(sc.shock) }))}
        />
      </Panel>
      <Panel
        title="Concentration across the book"
        subtitle="Pledged cover on every active facility, by security and by issuer"
      >
        <Table
          name="Concentration by security"
          cols={[
            { key: "label", label: "Security" },
            { key: "issuer", label: "Issuer" },
            {
              key: "value",
              label: "Pledged value (₹)",
              render: (r) => num(r.value),
            },
            { key: "facilities", label: "Facilities" },
            {
              key: "share",
              label: "Share of book",
              render: (r) => (
                <b className={r.share >= 25 ? "warn-text" : ""}>{r.share}%</b>
              ),
            },
          ]}
          rows={concentration.securities.map((r) => ({
            ...r,
            id: r.key,
            issuer: issuerOf(r.key),
          }))}
        />
        <p className="panel-note">
          Concentration here is measured across the lender's whole book. The
          caps in lending policy act per facility, so a security can sit inside
          every facility's cap and still be a large share of this table.
        </p>
      </Panel>
    </>
  );
}
