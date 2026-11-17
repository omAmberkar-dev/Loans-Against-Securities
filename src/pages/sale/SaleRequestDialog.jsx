/*
 * Authority to Sell the Collateral (Limit Monitoring → Action, human 2026-11-17): the maker's sale request.
 * The refund pop-up's look: the customer's card, the facility's figures, then each line TPI holds Pledged
 * (02) for the sanction, with today's price and LTV from the report and the units proposed to sell:
 *
 *   proposal  the shortfall covered line by line, the most valuable line first: units = ⌈ shortfall left ÷
 *             (price × LTV ÷ 100) ⌉, no more than the line's pledged quantity (docs/SALE-OF-SECURITIES.md)
 *
 * The maker may change any line's units (0 leaves it out). Send for Approval saves the request in SAP
 * (T019/T020, status 01 Raised); the checker approves it on Sale of Securities, and only then does TPI
 * get the change of account holder.
 */
import React, { useMemo, useState } from "react";
import { raiseSale } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { num } from "../../utils/format.js";
import { keyOfRecord, pledgingKey } from "../../utils/pledging.js";
import { RefundCustomerCard, useCustomerDetails } from "../collections/RefundRequests.jsx";
import "../collections/collections.css";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
const round2 = (v) => Math.round(v * 100) / 100;

/* The pledged lines with their price and LTV, and the proposal. `sapLines`: the sanction's own T003 lines
   ({ lineNo, securityClass, quantity }): a TPI line without its LineNo (TPI's list stopped sending it,
   2026-11-17) takes the number of the SAP line of the same security (and quantity), each used once. */
export function saleLinesOf(facility, pledging, sapLines = []) {
  const key = pledgingKey(facility.companyCode, facility.srNo);
  const pledged = (pledging?.records || [])
    .filter((r) => keyOfRecord(r) === key)
    .flatMap((r) => r.lines || [])
    .filter((l) => text(l.status) === "02" && Number(l.quantity) > 0);
  const reportLines = facility.lines || [];
  const taken = new Set();
  const sapNo = (p) => {
    const same = sapLines.filter((c) => !taken.has(c) && text(c.lineNo) && unpad(c.securityClass || c.securityId) === unpad(p.security));
    const c = same.find((x) => Number(x.quantity) === Number(p.quantity)) || same[0];
    if (!c) return "";
    taken.add(c);
    return text(c.lineNo);
  };
  const lines = pledged.map((p) => {
    const lineNo = text(p.lineNo) || sapNo(p);
    const r =
      reportLines.find((x) => text(x.lineNo) && unpad(x.lineNo) === unpad(lineNo)) ||
      reportLines.find((x) => unpad(x.classId) === unpad(p.security));
    const price = Number(r?.updatedPrice) || 0;
    const ltv = Number(r?.ltv ?? p.ltv) || 0;
    return {
      collLineNo: lineNo,
      security: text(p.security),
      name: text(r?.securityName) || text(p.security),
      isin: text(p.isin || r?.isin),
      pledgedQty: Number(p.quantity) || 0,
      price,
      ltvPct: ltv,
    };
  });
  // The shortfall covered by the most valuable lines first.
  let left = Math.max(0, Number(facility.shortfall) || 0);
  const order = [...lines].sort((a, b) => b.pledgedQty * b.price - a.pledgedQty * a.price);
  const proposed = new Map();
  for (const l of order) {
    const perUnit = (l.price * l.ltvPct) / 100;
    const units = left > 0 && perUnit > 0 ? Math.min(l.pledgedQty, Math.ceil(left / perUnit)) : 0;
    proposed.set(l.collLineNo, units);
    left -= units * perUnit;
  }
  return lines.map((l) => ({ ...l, proposedQty: proposed.get(l.collLineNo) || 0 }));
}

export function SaleRequestDialog({ facility: f, onClose, onDone }) {
  const { data, proposal } = useWorkspace();
  const customer = useCustomerDetails(f.customerNo);
  // The sanction's own T003 lines (the workspace's application), for a line number TPI does not give.
  const p = f.applicationId ? proposal(f.applicationId) : null;
  const sapLines = [...(p?.collateralLines || []), ...(p?.pendingCollateralLines || [])];
  const base = useMemo(() => saleLinesOf(f, data?.pledging, sapLines), [f, data?.pledging, p]);
  const [units, setUnits] = useState(() => Object.fromEntries(base.map((l) => [l.collLineNo, String(l.proposedQty)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const lines = base.map((l) => {
    const raw = units[l.collLineNo];
    const q = raw === "" ? 0 : Number(raw);
    const problem = !Number.isInteger(q) || q < 0
      ? "Whole units, 0 or more."
      : q > l.pledgedQty
        ? `No more than ${l.pledgedQty} pledged.`
        : q > 0 && !l.collLineNo
          ? "Its SAP line number is not known (neither TPI nor SAP gives it)."
          : "";
    return { ...l, qty: problem ? 0 : q, problem, value: round2((problem ? 0 : q) * l.price) };
  });
  const chosen = lines.filter((l) => l.qty > 0);
  const problems = lines.filter((l) => l.problem);
  const saleValue = round2(chosen.reduce((t, l) => t + l.value, 0));
  const cover = round2(chosen.reduce((t, l) => t + (l.value * l.ltvPct) / 100, 0));

  async function send() {
    if (!chosen.length || problems.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await raiseSale({
        companyCode: f.companyCode,
        srNo: f.srNo,
        sanctionNo: f.facilityId,
        customerNo: f.customerNo,
        customerName: customer.name || f.customerName,
        sanctionAmount: f.sanctionAmount,
        maxLoanNow: f.maxLoanNow,
        shortfall: f.shortfall,
        osAmount: f.outstanding,
        lines: chosen.map((l) => ({ collLineNo: l.collLineNo, security: l.security, isin: l.isin, pledgedQty: l.pledgedQty, proposedQty: l.qty, price: l.price, ltvPct: l.ltvPct })),
      });
      setDone(r);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal wide title="Authority to Sell" onClose={done ? onDone : onClose}>
      <div className="modal-body rf-body">
        <RefundCustomerCard customerNo={f.customerNo} customerName={f.customerName} companyCode={f.companyCode} customer={customer} />
        <div className="rf-summary sl-summary" aria-label="Facility">
          <div>
            <span>Facility</span>
            <b>{f.facilityId}</b>
          </div>
          <div>
            <span>Sanctioned Amount</span>
            <b>₹ {num(f.sanctionAmount || 0)}</b>
          </div>
          <div>
            <span>Max Loan Now</span>
            <b>₹ {num(f.maxLoanNow || 0)}</b>
          </div>
          <div className="rf-total">
            <span>Shortfall</span>
            <b>₹ {num(f.shortfall || 0)}</b>
          </div>
        </div>
        {done ? (
          <p className="notice info rf-done" role="status">
            {done.message} A checker approves it on Sale of Securities; TPI is asked to change the account holder only then.
          </p>
        ) : !base.length ? (
          <p className="rc-err" role="alert">
            TPI holds no Pledged line for this sanction, so there is nothing to sell.
          </p>
        ) : (
          <div className="rf-tree" role="table" aria-label="Pledged lines">
            <div className="rf-row sl-row rf-head" role="row">
              <span>Security</span>
              <span className="num">Pledged</span>
              <span className="num">Price (₹)</span>
              <span className="num">LTV</span>
              <span className="num">Units to Sell</span>
              <span className="num">Sale Value (₹)</span>
            </div>
            {lines.map((l) => (
              <div key={l.collLineNo} className="rf-row sl-row" role="row">
                <span>
                  <b>{l.name}</b>{" "}
                  <small className="muted">
                    {l.security} · {l.isin} · line {l.collLineNo ? unpad(l.collLineNo) : "?"}
                  </small>
                </span>
                <span className="num">{num(l.pledgedQty)}</span>
                <span className="num">{l.price ? num(l.price) : "—"}</span>
                <span className="num">{l.ltvPct ? `${l.ltvPct}%` : "—"}</span>
                <span className="num">
                  <input
                    aria-label={`Units of ${l.security} to sell`}
                    inputMode="numeric"
                    value={units[l.collLineNo]}
                    aria-invalid={!!l.problem}
                    onChange={(e) => setUnits((x) => ({ ...x, [l.collLineNo]: e.target.value.replace(/[^\d]/g, "") }))}
                  />
                  {l.problem && <small className="rc-err">{l.problem}</small>}
                </span>
                <span className="num">{num(l.value)}</span>
              </div>
            ))}
            <div className="rf-row sl-row rf-root" role="row">
              <span>
                <b>Total</b> <small className="muted">covers ₹ {num(cover)} of the ₹ {num(f.shortfall || 0)} shortfall (at the LTV)</small>
              </span>
              <span />
              <span />
              <span />
              <span className="num">
                <b>{num(chosen.reduce((t, l) => t + l.qty, 0))}</b>
              </span>
              <span className="num">
                <b>{num(saleValue)}</b>
              </span>
            </div>
          </div>
        )}
        {error && (
          <p className="rc-err" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-foot">
        {done ? (
          <Button onClick={onDone}>Close</Button>
        ) : (
          <>
            <Button secondary onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={send} loading={busy} disabled={!chosen.length || !!problems.length || busy}>
              Send for Approval
            </Button>
          </>
        )}
      </footer>
    </Modal>
  );
}
