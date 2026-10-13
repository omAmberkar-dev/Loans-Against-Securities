/*
 * The one modal slot. `modal` in the workspace says what is open: the reset dialog, a
 * workflow form, or a record's detail view, whose content comes from details/<type>.jsx.
 * A detail opened with `view: true` (a hyperlink on a screen with its own Action
 * column, such as the Drawdown Workbench) is a view only: its body, no action buttons.
 */
import React from "react";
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
import { requestDetail } from "./details/request.jsx";
import { saleDetail } from "./details/sale.jsx";
import { securityDetail } from "./details/security.jsx";
import { ResetWorkspace } from "./ResetWorkspaceModal.jsx";
import { ResultModal } from "./ResultModal.jsx";

const DETAILS = {
  customer: customerDetail,
  facility: facilityDetail,
  proposal: proposalDetail,
  collateral: collateralDetail,
  request: requestDetail,
  receipt: receiptDetail,
  invoice: invoiceDetail,
  margin: marginDetail,
  sale: saleDetail,
  journal: journalDetail,
  security: securityDetail,
  notification: notificationDetail,
};

export function ModalHost() {
  const workspace = useWorkspace();
  const { modal, setModal, error, setError, reload, setNotice, act } = workspace;
  const close = () => {
    setModal(null);
    setError("");
  };
  if (!modal) return null;
  if (modal.type === "reset")
    return (
      <ResetWorkspace
        onClose={close}
        onDone={async (message) => {
          await reload();
          setModal(null);
          setNotice(message);
        }}
      />
    );
  // The outcome of an SAP action, in place of the dialog it came from.
  if (modal.type === "result")
    return <ResultModal tone={modal.tone} title={modal.title} lines={modal.lines} onClose={close} />;
  if (modal.type === "form")
    return (
      <Modal
        title={modal.title}
        // A field that needs the room (the collateral lines) widens the whole form.
        wide={modal.fields.some((f) => f.wide) && "full"}
        onClose={close}
      >
        <Form
          fields={modal.fields}
          initial={modal.initial}
          columns={modal.columns}
          submit={modal.submit}
          onClose={close}
          onSubmit={(v) =>
            act(modal.action, { ...v, ...modal.extra }).then((r) =>
              modal.after?.(r),
            )
          }
        />
      </Modal>
    );
  const { title, sub, body, actions } = DETAILS[modal.type]?.(workspace) || {
    title: "",
    sub: "",
    body: null,
    actions: null,
  };
  return (
    <Modal
      title={title}
      subtitle={sub}
      wide={modal.type === "proposal"}
      onClose={close}
    >
      <div className="modal-body">
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {body}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={close}>
          Close
        </Button>
        <div className="button-row">{modal.view ? null : actions}</div>
      </footer>
    </Modal>
  );
}
