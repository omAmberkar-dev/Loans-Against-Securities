/*
 * The loan application's collateral, one line per security (workbook Loan Application
 * sheet). Both pick lists are the collateral master's own (collateralMaster.js): the
 * collateral type is any of SAP's product types, as on Collateral Master Maintenance, and
 * the security is any security that screen lists, narrowed to the type chosen. The LTV is
 * its row's in the LAS collateral table (ZFS_LAS_WEB_T002), and cannot be typed; a
 * security without one is flagged under its line and cannot be saved;
 * the quantity is typed. A line's total value is
 * quantity × collateral value, and its max loan that total × LTV ÷ 100; the
 * application's max loan is their total. "+" adds a line; ticked lines can be deleted
 * together.
 *
 * The collateral value (per unit) is FSDB's market price, never typed (human, 2026-11-03):
 * read through the server (GET /api/fsdb/rates, integrations/fsdb-rates.mjs) by the
 * security's ISIN in the collateral master, when a security is chosen, when the form opens
 * with lines (an edit: today's price, not the saved one, which is shown beside it when it
 * differs) and on Refresh rates. A change of security empties the value at once; an answer
 * for a security the line no longer holds is dropped. Under the value: FSDB's time
 * (DD-MM-YYYY HH:mm IST), the loader while it is read, or "Valuation unavailable: <reason>"
 * with Retry. A line without a valuation cannot be saved (valuationProblem).
 *
 * `valuationDateOf(values)` (the sanction form: its Start date; human, 2026-11-14): the prices
 * are FSDB's as of that day, not today's, and every line is valued again when it changes. A day
 * after today is today's price (fsdb-rates.mjs).
 */
import React, { useEffect, useRef, useState } from "react";
import { TableTotals } from "../components/TableTotals.jsx";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { getFsdbRates } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Combo } from "../components/Combo.jsx";
import { Loader } from "../components/Loader.jsx";
import { alphaOut } from "../utils/sapNumber.js";
import { isZero, localDay } from "../utils/format.js";
import {
  indian,
  lineValue,
  maxLoanAmount,
  parseAmount,
} from "../utils/amount.js";
import {
  DEFAULT_COLLATERAL_TYPE,
  collateralMasterRecords,
  missingLtv,
  sanctionCollateralTypeOptions,
  securityName,
  securityOptionLabel,
  securityTickers,
} from "./collateralMaster.js";
import { coverPatch, priceOutdated } from "./collateralCover.js";

let seq = 0;
/* `extra`: a line's own start, e.g. `shortfall` (collateralCover.js). */
export const newLine = (extra = {}) => ({
  key: ++seq,
  // Equity by default (human, 2026-11-11); any other type SAP offers can be chosen.
  productType: DEFAULT_COLLATERAL_TYPE,
  securityId: "",
  quantity: "",
  collateralValue: "",
  // FSDB's valuation of the line's security: { for, status, ... } (valuate below).
  rate: null,
  ...extra,
});

/* A saved line (the application as SAP holds it) as the form holds it, for an edit: its
   security by the collateral master's id and the quantity as typed. The per-unit value is
   FSDB's again, read when the form opens; the saved one is kept to show beside it. */
export const lineFrom = (l) => ({
  key: ++seq,
  productType: l.productType || "",
  securityId: l.entitySet ? `${l.entitySet}/${l.securityClass}` : "",
  quantity: l.quantity == null ? "" : String(l.quantity),
  collateralValue: "",
  rate: null,
  saved: l.unitValue ?? null,
  // SAP's purchase security deal on the line, if an Approve made one (shown, never sent).
  transaction: l.transaction || "",
});
/* FSDB's time of a price, "2026-11-03 11:50:00" → "03-11-2026 11:50 IST"; "" when unreadable. */
export const valuationStamp = (r) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(r?.timeIst ?? ""));
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]} IST` : "";
};
/* Why line l cannot be saved for its valuation, or "": still being read, or unavailable. */
export function valuationProblem(l) {
  if (!l?.securityId) return "";
  const v = l.rate;
  if (!v || v.for !== l.securityId || v.status === "loading")
    return "the FSDB market price is still being read. Wait for it, then save.";
  if (v.status !== "ok") return `valuation unavailable: ${v.error}`;
  return "";
}
/* The server's reason without its own "Valuation unavailable for <ISIN>: " lead. */
const reasonOf = (message) =>
  String(message || "FSDB gave no price.").replace(/^valuation unavailable for [^:]*:\s*/i, "");
let asked = 0;
/* A quantity as typed → units, or null when it is not a positive number (up to three
   decimals, for mutual fund units). */
export const units = (q) =>
  /^\d+(\.\d{1,3})?$/.test(String(q).trim()) && Number(q) > 0
    ? Number(q)
    : null;
/* What the form shares with its lines: the collateral master records by id (the
   security a line names, and so its LTV) and why they could not be loaded. Filled by
   CollateralLines when it loads; read by the form's totals and checks. */
export const collateralMaster = () => ({ records: new Map(), problem: "" });

const cell = { padding: "7px 8px", verticalAlign: "middle" };
const full = { width: "100%" };
const alert = { fontStyle: "normal" };

/* One pick list's state, as the shared form's load() fields keep theirs. */
const pending = { loading: true, items: [], error: "" };
function useList(load, empty, onLoaded) {
  const [list, setList] = useState(pending);
  useEffect(() => {
    let open = true;
    load().then(
      (items) => {
        onLoaded?.(items, "");
        open && setList({ items, error: items.length ? "" : empty });
      },
      (e) => {
        onLoaded?.([], e.message);
        open && setList({ items: [], error: e.message });
      },
    );
    return () => {
      open = false;
    };
  }, []);
  return list;
}

/* Under a line's collateral value: where it came from and when, that it is being read, or
   why there is none (with Retry). On an edit, the saved value when FSDB's differs. */
function Valuation({ line: l, n, retry }) {
  const rate = l.rate?.for === l.securityId ? l.rate : null;
  if (!l.securityId || !rate) return null;
  const note = { display: "block", marginTop: 3, lineHeight: 1.3 };
  if (rate.status === "loading")
    return (
      <small className="muted" style={note}>
        <Loader label={`Reading the FSDB price, line ${n}`} /> FSDB
      </small>
    );
  if (rate.status !== "ok")
    return (
      <small role="alert" style={note} aria-label={`Valuation, line ${n}`}>
        <em style={alert}>Valuation unavailable: {rate.error}</em>
        {rate.retry && (
          <Button type="button" small secondary style={{ marginTop: 4 }} onClick={retry}>
            Retry
          </Button>
        )}
      </small>
    );
  // The time is shown once for all lines, beside Refresh rates (human, 2026-11-03).
  if (isZero(l.saved) || l.saved === rate.price) return null;
  return (
    <small className="muted" style={note} aria-label={`Valuation, line ${n}`}>
      Saved: {indian(l.saved)}
    </small>
  );
}

/* Under a shortfall's line: nothing while all is well (human, 2026-11-12: "don't show this
   calculation" — the shortfall ÷ LTV and quantity × price working is not shown); only why no
   quantity was worked out (no live price, an outdated price), or that a typed quantity falls
   short of the shortfall. A function, not a component: no note, no row. */
const dmy = (iso) => String(iso || "").slice(0, 10).split("-").reverse().join("-");
function coverNote({ line: l, n, ltv, rate, max }) {
  const warn = (text) => (
    <small role="alert" aria-label={`Shortfall cover, line ${n}`}>
      <em style={alert}>{text}</em>
    </small>
  );
  if (!l.securityId) return null;
  // No LTV: the line's own note below says so (noLtv).
  if (!(Number(ltv) > 0)) return null;
  if (!rate || rate.status === "loading") return null;
  if (rate.status !== "ok") return warn("No live price, so the quantity was not worked out: Retry or Refresh rates, or enter it.");
  const typed = l.quantity !== "" && l.quantity !== l.autoQuantity;
  if (!typed && priceOutdated(rate))
    return warn(
      `The live price is from ${dmy(rate.valuationDate || rate.timeIst)}, not the latest trading day, so the quantity was not worked out. Refresh rates, or enter the quantity after checking the price.`,
    );
  if (max != null && max < l.shortfall) return warn("The quantity entered does not cover the shortfall.");
  return null;
}

export function CollateralLines({ value: lines, onChange, master, error, valuationDateOf, values }) {
  /* The day the prices are of: the sanction's start date when the form gives one before today; ""
     (today's prices, as before) otherwise. A start date after today is priced today (FSDB has no
     future prices). */
  const startDay = String((valuationDateOf ? valuationDateOf(values || {}) : "") || "");
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(startDay) && startDay < localDay() ? startDay : "";
  const [ticked, setTicked] = useState([]),
    [refreshing, setRefreshing] = useState(false);
  // The latest FSDB time among the lines valued, shown once beside Refresh rates.
  const pricedAt = lines
    .map((l) => (l.rate?.for === l.securityId && l.rate.status === "ok" ? l.rate : null))
    .filter(Boolean)
    .sort((x, y) => String(y.timeIst || y.time || "").localeCompare(String(x.timeIst || x.time || "")))
    .map(valuationStamp)
    .find(Boolean);
  const types = useList(
    sanctionCollateralTypeOptions,
    "SAP returned neither Equity nor Mutual Fund as a collateral type.",
  );
  // FSDB's exchange tickers of the master's securities, for the Security pick list's text.
  const [tickers, setTickers] = useState(new Map());
  // Every collateral master security; one without an LTV is flagged under its line.
  const records = useList(
    collateralMasterRecords,
    "The collateral master holds no securities yet. Add them in Collateral Master Maintenance first.",
    (items, problem) => {
      master.records = new Map(items.map((r) => [r.id, r]));
      master.problem = problem;
      if (items.length) securityTickers(items).then(setTickers);
    },
  );
  /* Lines the form opened with (an edit) are valued from the master, which arrives after
     them: once it has, the form is told, so its max loan and totals are worked out at once
     rather than at the user's first change (human, 2026-10-29). */
  const latest = useRef(lines);
  latest.current = lines;
  useEffect(() => {
    if (!records.loading && latest.current.some((l) => l.securityId)) onChange([...latest.current]);
  }, [records.loading]);
  /* A change made after a wait (an FSDB answer) goes to the lines as they are then, through
     the form's latest onChange, so it never undoes what was typed meanwhile. */
  const changed = useRef(onChange);
  changed.current = onChange;
  const commit = (next) => {
    latest.current = next;
    changed.current(next);
  };
  const set = (key, patch) =>
    commit(latest.current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  /*
   * Reads FSDB's price for the lines `keys` (all of them on Refresh rates): one request for
   * them all. Each is marked loading first, its value emptied unless it is the same
   * security's (a refresh keeps the shown price until the new one comes). An answer is
   * taken only by a line still waiting on that very request.
   */
  const valuate = (keys, refresh = false) => {
    const wanted = [];
    const next = latest.current.map((l) => {
      if (!keys.includes(l.key) || !l.securityId) return l;
      const r = master.records.get(l.securityId);
      if (!r) return l;
      const isin = String(r.isin ?? "").trim().toUpperCase();
      const same = l.rate?.for === l.securityId && l.rate.status === "ok";
      if (!isin)
        return {
          ...l,
          collateralValue: "",
          rate: {
            for: l.securityId,
            status: "error",
            error: `the collateral master holds no ISIN for security class ${r.securityClass}, so FSDB cannot value it.`,
          },
        };
      const rate = { for: l.securityId, status: "loading", isin, req: ++asked };
      wanted.push({ key: l.key, req: rate.req, isin });
      return { ...l, collateralValue: refresh && same ? l.collateralValue : "", rate };
    });
    commit(next);
    if (!wanted.length) return Promise.resolve();
    const answer = (fill) =>
      commit(
        latest.current.map((l) => {
          const w = wanted.find((x) => x.key === l.key);
          return w && l.rate?.req === w.req ? { ...l, ...fill(w, l) } : l;
        }),
      );
    const failed = (l, message) => ({
      collateralValue: "",
      rate: { for: l.securityId, status: "error", error: reasonOf(message), retry: true },
    });
    return getFsdbRates([...new Set(wanted.map((w) => w.isin))], { refresh, date: asOfNow.current }).then(
      ({ rates = [], unavailable = [] } = {}) =>
        answer((w, l) => {
          const r = rates.find((x) => String(x.isin).toUpperCase() === w.isin);
          // Never 0, never without FSDB's time: such an answer is no valuation.
          if (r && Number.isFinite(r.price) && r.price > 0 && valuationStamp(r))
            return { collateralValue: indian(r.price), rate: { ...r, for: l.securityId, status: "ok" } };
          return failed(l, unavailable.find((x) => String(x.isin).toUpperCase() === w.isin)?.error);
        }),
      (e) => answer((w, l) => failed(l, e.message)),
    );
  };
  /* A line holding a security FSDB has not been asked about (just chosen, or the form
     opened with it) is valued once the collateral master is there to name its ISIN. */
  useEffect(() => {
    if (records.loading) return;
    const due = lines.filter((l) => l.securityId && master.records.has(l.securityId) && l.rate?.for !== l.securityId);
    if (due.length) valuate(due.map((l) => l.key));
  }, [lines, records.loading]);
  /* A shortfall line's quantity follows its security's LTV and live price (coverPatch): worked
     out again when another security is chosen, when a price arrives or is refreshed, and when
     the shortfall changes, until the maker types one. Total value, LTV % and max loan follow
     the quantity as they do for any line. */
  useEffect(() => {
    if (records.loading) return;
    let touched = false;
    const next = latest.current.map((l) => {
      const patch = coverPatch(l, master.records.get(l.securityId)?.ltvPercent);
      if (!patch) return l;
      touched = true;
      return { ...l, ...patch };
    });
    if (touched) commit(next);
  }, [lines, records.loading]);
  /* A new start date values every line again as of that day (an edit's lines too); the first
     render's lines are valued by the effect above. */
  const asOfNow = useRef(asOf);
  asOfNow.current = asOf;
  const pricedFor = useRef(asOf);
  useEffect(() => {
    if (pricedFor.current === asOf) return;
    pricedFor.current = asOf;
    if (records.loading) return;
    const keys = latest.current.filter((l) => l.securityId).map((l) => l.key);
    if (keys.length) valuate(keys);
  }, [asOf, records.loading]);
  const refresh = () => {
    setRefreshing(true);
    valuate(latest.current.map((l) => l.key), true).finally(() => setRefreshing(false));
  };
  const remove = () => {
    onChange(lines.filter((l) => !ticked.includes(l.key)));
    setTicked([]);
  };
  const all = lines.length > 0 && ticked.length === lines.length;
  // A line's total value and max loan, as its row shows them (null until it has them).
  const lineTotal = (l) => lineValue(units(l.quantity), parseAmount(l.collateralValue).value ?? null);
  const lineMax = (l) => maxLoanAmount(lineTotal(l), master.records.get(l.securityId)?.ltvPercent ?? null);
  const whole = (figure) => (l) => (lines.every((x) => figure(x) != null) ? figure(l) : null);
  /* Every SAP product type, as Collateral Master Maintenance lists them. */
  const typeOptions = types.items;
  const ofType = (type) => records.items.filter((r) => r.productType === type);
  const placeholder = (list, ready) =>
    list.loading ? "Loading…" : list.error ? "Unavailable" : ready;
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      {[types.error, records.error].filter(Boolean).map((e) => (
        <div
          key={e}
          className="error"
          role="alert"
          style={{ marginBottom: 10 }}
        >
          {e}
        </div>
      ))}
      <div
        className="table-wrap"
        style={{ border: "1px solid var(--line)", borderRadius: 6 }}
      >
        {/* Fixed layout: the security column takes what the others leave, so a long
            security name never pushes the table wider than the form. At least 936px, so a
            tablet (1024) shows every column without scrolling sideways (human, 2026-11-03). */}
        <table style={{ tableLayout: "fixed", minWidth: 936 }}>
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }}>
                <input
                  type="checkbox"
                  aria-label="Select all collateral lines"
                  data-tip="Select every line, to delete them together"
                  checked={all}
                  onChange={() => setTicked(all ? [] : lines.map((l) => l.key))}
                />
              </th>
              <th
                style={{ ...cell, width: 170 }}
                data-tip="SAP product type, the same list Collateral Master Maintenance uses"
              >
                Collateral type *
              </th>
              <th
                style={cell}
                data-tip="A security class from the collateral master, of the type chosen"
              >
                Security *
              </th>
              <th
                style={{ ...cell, width: 100 }}
                className="numeric"
                data-tip="Units held, up to 3 decimals. Saved with the line."
              >
                Quantity *
              </th>
              <th
                style={{ ...cell, width: 150 }}
                className="numeric"
                data-tip="FSDB's market price of one unit, filled when the security is chosen. It cannot be typed."
              >
                Collateral value (₹) *
              </th>
              <th
                style={{ ...cell, width: 130 }}
                className="numeric"
                data-tip="Quantity × collateral value"
              >
                Total value (₹)
              </th>
              <th
                style={{ ...cell, width: 76 }}
                className="numeric"
                data-tip="The security's LTV from the collateral master. It cannot be edited."
              >
                LTV %
              </th>
              <th
                style={{ ...cell, width: 124 }}
                className="numeric"
                data-tip="Total value × LTV ÷ 100"
              >
                Max loan (₹)
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const sec = master.records.get(l.securityId),
                parsed = parseAmount(l.collateralValue),
                ltv = sec?.ltvPercent ?? null,
                // Total value = quantity × collateral value; max loan = total × LTV ÷ 100.
                total = lineValue(units(l.quantity), parsed.value ?? null),
                max = maxLoanAmount(total, ltv),
                noLtv = missingLtv(sec),
                // FSDB's valuation, only while it is of the security the line holds.
                rate = l.rate?.for === l.securityId ? l.rate : null;
              return (
                <React.Fragment key={l.key}>
                  <tr>
                    <td style={cell}>
                      <input
                        type="checkbox"
                        aria-label={`Select collateral line ${i + 1}`}
                        checked={ticked.includes(l.key)}
                        onChange={() =>
                          setTicked(
                            ticked.includes(l.key)
                              ? ticked.filter((k) => k !== l.key)
                              : [...ticked, l.key],
                          )
                        }
                      />
                    </td>
                    <td style={cell}>
                      <Combo
                        label={`Collateral type, line ${i + 1}`}
                        options={typeOptions}
                        value={l.productType}
                        busy={types.loading}
                        disabled={!typeOptions.length}
                        placeholder={placeholder(types, "Select…")}
                        onChange={(productType) =>
                          /* The security list is the new type's: a security of the
                             old type no longer belongs, and its LTV and price go with it. */
                          set(l.key, {
                            productType,
                            ...(sec?.productType !== productType && {
                              securityId: "",
                              collateralValue: "",
                              rate: null,
                            }),
                          })
                        }
                      />
                    </td>
                    <td style={cell}>
                      <Combo
                        label={`Security, line ${i + 1}`}
                        // The name and ticker shown; the ISIN and class only searched by.
                        options={ofType(l.productType).map((r) => ({
                          value: r.id,
                          label: securityOptionLabel(r, tickers.get(String(r.isin ?? "").trim().toUpperCase())),
                          search: [r.isin, r.securityClass].filter(Boolean).join(" "),
                        }))}
                        // Once chosen, the field shows the NSE name alone (human, 2026-11-11), e.g.
                        // "ETERNAL"; without a ticker from FSDB, the security's name.
                        display={(id) => {
                          const r = master.records.get(id);
                          const t = tickers.get(String(r?.isin ?? "").trim().toUpperCase());
                          return t?.symbol || securityName(r || {}) || r?.securityClass || id;
                        }}
                        value={l.securityId}
                        busy={records.loading}
                        disabled={
                          !l.productType || !ofType(l.productType).length
                        }
                        placeholder={placeholder(
                          records,
                          !l.productType
                            ? "Choose a type first"
                            : ofType(l.productType).length
                              ? "Select…"
                              : "No securities of this type",
                        )}
                        /* Another security: the old price goes at once, and the
                           new one is read (the effect above). */
                        onChange={(securityId) =>
                          securityId !== l.securityId &&
                          set(l.key, { securityId, collateralValue: "", rate: null })
                        }
                      />
                    </td>
                    <td style={cell}>
                      <input
                        style={full}
                        aria-label={`Quantity, line ${i + 1}`}
                        className="amount"
                        inputMode="decimal"
                        // A hint, not a figure: an empty quantity never reads as 0.
                        placeholder="e.g. 100"
                        aria-invalid={
                          (l.quantity !== "" && units(l.quantity) == null) ||
                          undefined
                        }
                        value={l.quantity}
                        onChange={(e) =>
                          set(l.key, { quantity: e.target.value })
                        }
                      />
                    </td>
                    <td style={cell}>
                      {/* FSDB's price: read-only, never typed or guessed. */}
                      <input
                        aria-label={`Collateral value, line ${i + 1}`}
                        className="amount"
                        // Darker than other read-only fields: it is the figure the line is valued at.
                        style={{ ...full, color: "var(--text-primary)", fontWeight: 600 }}
                        readOnly
                        aria-readonly="true"
                        tabIndex={-1}
                        aria-invalid={rate?.status === "error" || undefined}
                        aria-busy={rate?.status === "loading" || undefined}
                        data-tip="FSDB's market price of one unit. It cannot be typed."
                        placeholder="—"
                        value={l.collateralValue}
                      />
                      <Valuation
                        line={l}
                        n={i + 1}
                        retry={() => valuate([l.key])}
                      />
                    </td>
                    <td
                      style={cell}
                      className="numeric"
                      aria-label={`Total value, line ${i + 1}`}
                    >
                      {total == null ? "—" : isZero(total) ? "" : indian(total)}
                    </td>
                    <td style={cell}>
                      {/* The security's own LTV: read-only, never typed or assumed. */}
                      <input
                        style={full}
                        aria-label={`LTV %, line ${i + 1}`}
                        className="amount"
                        readOnly
                        aria-readonly="true"
                        tabIndex={-1}
                        data-tip="From the security's collateral master record. It cannot be edited."
                        placeholder="—"
                        value={isZero(ltv) ? "" : ltv + "%"}
                      />
                    </td>
                    <td style={cell} className="numeric">
                      {max == null ? "—" : isZero(max) ? "" : indian(max)}
                    </td>
                  </tr>
                  {/* The purchase security deal SAP made on the line at an Approve: read only. */}
                  {l.transaction && (
                    <tr>
                      <td />
                      <td colSpan="7" style={{ ...cell, paddingTop: 0 }}>
                        <small className="muted" aria-label={`Purchase Transaction No., line ${i + 1}`}>
                          Purchase Transaction No. {alphaOut(l.transaction)} (SAP)
                        </small>
                      </td>
                    </tr>
                  )}
                  {/* A shortfall's line: why it has no quantity, only when there is something to say. */}
                  {l.shortfall > 0 &&
                    [coverNote({ line: l, n: i + 1, ltv, rate, max })].map(
                      (note) =>
                        note && (
                          <tr key="cover">
                            <td />
                            <td colSpan="7" style={{ ...cell, paddingTop: 0 }}>
                              {note}
                            </td>
                          </tr>
                        ),
                    )}
                  {/* A security without an LTV: the reason, under the line. */}
                  {noLtv && (
                    <tr>
                      <td />
                      <td colSpan="7" style={{ ...cell, paddingTop: 0 }}>
                        <small role="alert">
                          <em style={alert}>{noLtv}</em>
                        </small>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {!lines.length && (
              <tr>
                <td colSpan="8" style={{ ...cell, color: "var(--muted)" }}>
                  No collateral added. Use “Add collateral” to add a security.
                </td>
              </tr>
            )}
          </tbody>
          {/* A total only once every line has its figure (human, 2026-11-03): a line still
              without one is no 0, so the total reads "—" rather than understated. */}
          <TableTotals
            highlight
            rows={lines}
            columns={[
              null,
              null,
              null,
              null,
              null,
              { key: "total", export: whole(lineTotal) },
              null,
              { key: "maxLoan", export: whole(lineMax) },
            ]}
          />
        </table>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <Button
          type="button"
          secondary
          tip="Add another security to this application"
          onClick={() => onChange([...lines, newLine()])}
        >
          <Plus size={15} />
          Add collateral
        </Button>
        <Button
          type="button"
          secondary
          disabled={!ticked.length}
          tip="Remove the ticked lines"
          onClick={remove}
        >
          <Trash2 size={15} />
          Delete selected
        </Button>
        <Button
          type="button"
          secondary
          disabled={!lines.some((l) => master.records.has(l.securityId))}
          loading={refreshing}
          tip="Read every line's market price from FSDB again"
          onClick={refresh}
        >
          <RefreshCw size={15} />
          Refresh rates
        </Button>
        {pricedAt && (
          <small className="muted" aria-label="FSDB valuation time" style={{ alignSelf: "center" }}>
            Prices as of {pricedAt} · FSDB{asOf ? ` · for the start date ${asOf.split("-").reverse().join("-")}` : ""}
          </small>
        )}
      </div>
      {error && (
        <small role="alert" style={{ display: "block", marginTop: 8 }}>
          <em style={alert}>{error}</em>
        </small>
      )}
    </div>
  );
}
