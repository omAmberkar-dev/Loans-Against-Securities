/*
 * The Limit Monitoring Report's Action pop-up (human, 2026-11-04): the three ways a facility whose
 * collateral value fell can be brought back, to choose one. Continue hands the choice to
 * `onSelect(option, row)`: Do Prepayment and Pledge Extra Collateral open their screens there
 * (LimitMonitoringReport.jsx); the pop-up itself records nothing and calls no API.
 * `availability` ({ [id]: { disabled, note } }) says, under an option, why it cannot be taken
 * or what Continue will open.
 */
import React, { useState } from "react";
import { Gavel, HandCoins, ShieldPlus } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { num } from "../../utils/format.js";

/* The options, in the business's order. `id` is what onSelect switches on. */
export const LIMIT_ACTIONS = [
  {
    id: "prepayment",
    title: "Do Prepayment",
    description: "Repay part of the loan so the exposure is back within the collateral's cover.",
    icon: HandCoins,
  },
  {
    id: "pledge",
    title: "Pledge Extra Collateral",
    description: "Pledge additional securities to restore the facility's collateral value.",
    icon: ShieldPlus,
  },
  {
    id: "sell",
    title: "Authority to Sell the Collateral",
    description: "Authorise the sale of pledged collateral to reduce the outstanding loan.",
    icon: Gavel,
  },
];

export function LimitActionModal({ row, onClose, onSelect, availability = {} }) {
  const [choice, setChoice] = useState(null);
  const option = LIMIT_ACTIONS.find((o) => o.id === choice);
  return (
    <Modal
      wide="compact"
      title="Choose an action"
      subtitle={`Facility ${row.facilityId}${row.customerName ? ` · ${row.customerName}` : ""}`}
      onClose={onClose}
    >
      <div className="modal-body">
        {/* Why the action is offered: the fall, in the table's own figures. */}
        <p className="lm-action-why">
          The updated max loan amount ({num(row.updatedCollateralValue)}) is {num(Math.abs(row.difference))} below
          the outstanding ({num(row.previousCollateralValue)}){row.currentLtv != null ? `: current LTV ${row.currentLtv}%` : ""}.
        </p>
        <div className="lm-options" role="group" aria-label="Actions">
          {LIMIT_ACTIONS.map(({ id, title, description, icon: Icon }) => {
            const a = availability[id] || {};
            return (
              <button
                key={id}
                type="button"
                className={"lm-option" + (choice === id ? " selected" : "")}
                aria-pressed={choice === id}
                disabled={!!a.disabled}
                onClick={() => setChoice(id)}
              >
                <span className="lm-option-icon" aria-hidden="true">
                  <Icon size={20} />
                </span>
                <span className="lm-option-text">
                  <strong>{title}</strong>
                  <small>{description}</small>
                  {a.note && <small className="lm-option-note">{a.note}</small>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Cancel
        </Button>
        <div className="button-row">
          <Button disabled={!option} onClick={() => option && onSelect(option, row)}>
            Continue
          </Button>
        </div>
      </footer>
    </Modal>
  );
}
