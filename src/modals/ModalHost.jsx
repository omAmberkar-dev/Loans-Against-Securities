/*
 * The one modal slot. `modal` in the workspace says what is open: a
 * workflow form, or a record's detail view, whose content comes from details/<type>.jsx.
 * A detail opened with `view: true` (a hyperlink on a screen with its own Action
 * column, such as the Drawdown Workbench) is a view only: its body, no action buttons.
 * A detail's `tools` only show something (the Drawdown Memo), so a view keeps them.
 */
import React, { useEffect, useRef } from "react";
import { Button } from "../components/Button.jsx";
import { Form } from "../components/Form.jsx";
import { Modal } from "../components/Modal.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { collateralDetail } from "./details/collateral.jsx";
import { customerDetail } from "./details/customer.jsx";
import { facilityDetail } from "./details/facility.jsx";
import { invoiceDetail } from "./details/invoice.jsx";
import { journalDetail } from "./details/journal.jsx";
import { marginDetail } from "./details/margin.jsx";
import { notificationDetail } from "./details/notification.jsx";
import { proposalDetail } from "./details/proposal.jsx";
import { receiptDetail } from "./details/receipt.jsx";
import { receiptAllocationDetail } from "./details/receiptAllocation.jsx";
import { requestDetail } from "./details/request.jsx";
import { saleDetail } from "./details/sale.jsx";
import { securityDetail } from "./details/security.jsx";
import { ResultModal } from "./ResultModal.jsx";

const DETAILS = {
  customer: customerDetail,
  facility: facilityDetail,
  proposal: proposalDetail,
  collateral: collateralDetail,
  request: requestDetail,
  receipt: receiptDetail,
  receiptAllocation: receiptAllocationDetail,
  invoice: invoiceDetail,
  margin: marginDetail,
  sale: saleDetail,
  journal: journalDetail,
  security: securityDetail,
  notification: notificationDetail,
};

/* A form's dialog size: the sanction form's width for a data-entry form; the collateral
   master's create and edit keep theirs; a short form (one or two inputs: a reason, a
   remark) stays small. */
const formSize = (modal) => {
  if (/^collateralMaster/.test(modal.action)) return modal.fields.some((f) => f.wide) ? "full" : "form";
  const inputs = modal.fields.filter((f) => f.type !== "heading").length;
  return modal.fields.some((f) => f.wide) || inputs > 3 ? "form" : undefined;
};

/* Previews that keep the small size (human, 2026-10-29): a notification, and a collateral's. */
const SMALL = new Set(["notification"]);

/* The picture beside each preview's heading (human, 2026-10-29). */
const PREVIEW_ART = {
  customer: "customers",
  facility: "bank",
  proposal: "approval",
  collateral: "collateral",
  request: "drawdown",
  receipt: "wallet",
  invoice: "analytics",
  margin: "analytics",
  sale: "wallet",
  journal: "bank",
  security: "collateral",
};

export function ModalHost() {
  const workspace = useWorkspace();
  const { modal, setModal, error, setError, act } = workspace;
  // A refusal shown at the top of a detail scrolled down to its buttons: brought into view.
  const errorRef = useRef(null);
  // The form save in flight: { modal, promise } (the command's own promise), else null.
  const saving = useRef(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [error]);
  const close = () => {
    setModal(null);
    setError("");
  };
  if (!modal) return null;
  // The outcome of an SAP action, in place of the dialog it came from.
  if (modal.type === "result")
    return <ResultModal tone={modal.tone} title={modal.title} lines={modal.lines} onClose={close} />;
  /* A form closed without saving runs its onCancel (App.jsx form), e.g. to release a portal
     application locked while its LAS application is created. A save closes it without this.
     Closed while its save is still in flight (Cancel, Esc, the backdrop): onCancel waits for the
     save and runs only if it failed. The server checks the portal lock before writing SAP and
     forwards after; releasing it mid-save would leave an LAS application the portal never hears of. */
  const cancelForm = () => {
    const current = modal;
    const inFlight = saving.current?.modal === current ? saving.current.promise : null;
    if (!current.onCancel) close();
    else if (inFlight) {
      inFlight.then(
        () => {},
        () => current.onCancel(),
      );
      close();
    } else {
      current.onCancel();
      close();
    }
  };
  const submitForm = (v) => {
    const current = modal;
    const promise = act(current.action, { ...v, ...current.extra });
    saving.current = { modal: current, promise };
    const settled = () => {
      if (saving.current?.promise === promise) saving.current = null;
    };
    promise.then(settled, settled);
    return promise.then((r) => current.after?.(r));
  };
  if (modal.type === "form")
    return (
      <Modal
        title={modal.title}
        // Every data-entry form at the sanction form's width (human, 2026-10-29), but for the
        // collateral creation form (its own size) and a short one (a reason, a remark); a form
        // that names its own size keeps it (human, 2026-11-03).
        wide={modal.size || formSize(modal)}
        // The sanction form's heading carries its picture, as the previews' do.
        art={/^proposal/.test(modal.action) ? "approval" : undefined}
        onClose={cancelForm}
      >
        <Form
          fields={modal.fields}
          initial={modal.initial}
          columns={modal.columns}
          submit={modal.submit}
          confirm={modal.confirm}
          gate={modal.gate}
          // Every form's action is SAP's (LAS keeps no data of its own).
          waiting="Waiting for SAP"
          onClose={cancelForm}
          onSubmit={submitForm}
        />
      </Modal>
    );
  const { title, sub, body, actions, tools, pinned } = DETAILS[modal.type]?.(workspace) || {
    title: "",
    sub: "",
    body: null,
    actions: null,
  };
  return (
    <Modal
      title={title}
      subtitle={sub}
      // A record's preview (an application, a drawdown, a receipt…) opens at the shared preview
      // width (human, 2026-10-29); a notification stays small; an allocation takes every inch.
      wide={modal.type === "receiptAllocation" ? "full" : SMALL.has(modal.type) ? undefined : "preview"}
      art={PREVIEW_ART[modal.type]}
      onClose={close}
    >
      <div className="modal-body">
        {error && (
          <div className="error" role="alert" ref={errorRef}>
            {error}
          </div>
        )}
        {body}
      </div>
      {/* A strip that stays under the scrolling body, above the footer (the review notes / approval remarks). */}
      {pinned}
      <footer className="modal-foot">
        <Button secondary onClick={close}>
          Close
        </Button>
        <div className="button-row">
          {tools}
          {modal.view ? null : actions}
        </div>
      </footer>
    </Modal>
  );
}
