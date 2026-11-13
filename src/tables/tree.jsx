/*
 * A list as a tree (human, 2026-11-12: "a hierarchical expandable/collapsible tree structure
 * wherever multiple allocations exist against the same Sanction", after the Limit Monitoring
 * Report's tree, LimitTree.jsx): Table's opt-in `tree` prop groups its filtered, sorted rows
 * under a parent row, one per group, the rows of a group as its leaves.
 *
 * `tree`: {
 *   of(row)        the row's group key; rows of different keys never share a parent
 *   label(group)   the parent row's text ({ key, rows }), beside its toggle
 *   noun           [singular, plural] of a group, for the counts ("sanction", "sanctions")
 *   repeat         column keys the parent already shows (the sanction, its customer): blank on
 *                  the leaves so they are not repeated line after line; still searched,
 *                  sorted and exported
 * }
 */
import React from "react";
import { FacilityLink } from "../pages/loans/trm-deal/FacilityLink.jsx";
import { date } from "../utils/format.js";
import { alphaOut } from "../utils/sapNumber.js";
import { drawdownKey, sanctionKey } from "./tree.js";

export { drawdownKey, sanctionKey, treeGroups } from "./tree.js";

/* The parent's second line: its customer, company code and latest allocation date (and, for a
   drawdown, its sanction), as each tree's label gives them. */
const latestOf = (rows, dateOf) =>
  rows
    .map((r) => String(dateOf(r) ?? "").slice(0, 10))
    .filter(Boolean)
    .sort()
    .pop();
const customerText = (customer, customerNo) => (customer && customerNo ? `${customer} (${customerNo})` : customer || customerNo);

/*
 * Allocations under their Sanction (human, 2026-11-12): the parent names the sanction (its
 * facility pop-up), how many allocations it holds, its customer and company code and its latest
 * allocation date; the leaves are the allocations. Lines without a sanction share one "No
 * sanction" parent per company code. Each screen says where its rows keep the fields.
 */
export function sanctionTree({
  companyOf = (r) => r.companyCode,
  sanctionOf = (r) => r.sanctionNo,
  customerOf = (r) => r.customerName,
  customerNoOf = (r) => r.customerCode,
  dateOf = (r) => r.date,
  noun = ["allocation", "allocations"],
  repeat = [],
} = {}) {
  return {
    of: (r) => sanctionKey(companyOf(r), sanctionOf(r)),
    noun: ["sanction", "sanctions"],
    repeat,
    label: ({ rows }) => {
      const first = rows[0] || {};
      const companyCode = String(companyOf(first) ?? "").trim();
      const sanction = alphaOut(String(sanctionOf(first) ?? "").trim());
      const customer = customerOf(first);
      const customerNo = alphaOut(String(customerNoOf(first) ?? "").trim());
      const latest = rows
        .map((r) => String(dateOf(r) ?? "").slice(0, 10))
        .filter(Boolean)
        .sort()
        .pop();
      return (
        <span className="lm-stack table-tree-label">
          <b>
            {sanction ? <FacilityLink number={sanction} companyCode={companyCode} /> : "No sanction"}
            <span className="lm-count">
              {" "}
              · {rows.length} {rows.length === 1 ? noun[0] : noun[1]}
            </span>
          </b>
          <small className="lm-customer">
            {[customer && customerNo ? `${customer} (${customerNo})` : customer || customerNo, companyCode && `Company ${companyCode}`, latest && `Latest ${date(latest)}`]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </span>
      );
    },
  };
}

/*
 * Allocations under their Drawdown (human, 2026-11-13: "each Drawdown must have its own
 * expandable/collapsible parent node", as the sanction tree above lays its parents out): the parent
 * names the drawdown (`drawdownLink(number, companyCode)`, else its number), how many allocations it
 * holds, its sanction, customer and company code and its latest allocation date; the leaves are
 * its allocations, each under exactly one drawdown (drawdownKey). Lines without a disbursement
 * number share one "No drawdown" parent per sanction.
 */
export function drawdownTree({
  companyOf = (r) => r.companyCode,
  sanctionOf = (r) => r.sanctionNo,
  drawdownOf = (r) => r.disbursementNo,
  customerOf = (r) => r.customerName,
  customerNoOf = (r) => r.customerCode,
  dateOf = (r) => r.date,
  drawdownLink = null,
  noun = ["allocation", "allocations"],
  repeat = [],
} = {}) {
  return {
    of: (r) => drawdownKey(companyOf(r), sanctionOf(r), drawdownOf(r)),
    noun: ["drawdown", "drawdowns"],
    repeat,
    label: ({ rows }) => {
      const first = rows[0] || {};
      const companyCode = String(companyOf(first) ?? "").trim();
      const sanction = alphaOut(String(sanctionOf(first) ?? "").trim());
      const drawdown = alphaOut(String(drawdownOf(first) ?? "").trim());
      const latest = latestOf(rows, dateOf);
      return (
        <span className="lm-stack table-tree-label">
          <b>
            {drawdown ? (
              <>
                Drawdown {drawdownLink ? drawdownLink(drawdown, companyCode) : drawdown}
              </>
            ) : (
              "No drawdown"
            )}
            <span className="lm-count">
              {" "}
              · {rows.length} {rows.length === 1 ? noun[0] : noun[1]}
            </span>
          </b>
          <small className="lm-customer">
            {[
              sanction ? `Sanction ${sanction}` : "No sanction",
              customerText(customerOf(first), alphaOut(String(customerNoOf(first) ?? "").trim())),
              companyCode && `Company ${companyCode}`,
              latest && `Latest ${date(latest)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </span>
      );
    },
  };
}
