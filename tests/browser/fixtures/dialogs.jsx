import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Modal } from "../../../src/components/Modal.jsx";
import { Combo } from "../../../src/components/Combo.jsx";
import { ReturnDialog } from "../../../src/pages/customers/CustomerRequestActions.jsx";
import "../../../src/styles/tokens.css";
import "../../../src/styles/base.css";
import "../../../src/styles/components.css";
import "../../../src/styles/customerQueue.css";
import "../../../src/pages/collections/collections.css";
import "../../../src/pages/collections/allocation.css";
import "../../../src/pages/loans/loans.css";
import "../../../src/styles/reportingTheme.css";
import "../../../src/styles/uniform.css";

function DialogChecks() {
  const [open, setOpen] = useState(false);
  const [nested, setNested] = useState(false);
  const [second, setSecond] = useState(false);
  const [value, setValue] = useState("");
  const [action, setAction] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Open review</button>
    <button onClick={() => setAction(true)}>Open customer action</button>
    {action && <ReturnDialog request={{ id: "CR-TEST", name: "Infrastructure Holdings Private Limited", createdBy: "maker" }} onClose={() => setAction(false)} onConfirm={() => {}} />}
    {open && <Modal title="Review a long application with supporting details" wide="form" onClose={() => setOpen(false)}>
      <div className="modal-body">
        <button onClick={() => setSecond(!second)}>Switch section</button>
        <div hidden={second}><label>Reference<input aria-label="Reference" /></label></div>
        <div hidden={!second}><label>Private notes<textarea aria-label="Private notes" /></label></div>
        <button onClick={() => setNested(true)}>Open confirmation</button>
        <div style={{ height: 700 }} />
        <Combo label="Security" value={value} options={Array.from({ length: 30 }, (_, i) => ({ value: String(i), label: `Security ${i} — Example Infrastructure Holdings Private Limited` }))} onChange={setValue} />
      </div>
      <footer className="modal-foot"><button onClick={() => setOpen(false)}>Cancel review</button></footer>
    </Modal>}
    {nested && <Modal title="Confirm review" band={false} onClose={() => setNested(false)}>
      <div className="modal-body">Check the application before continuing.</div>
      <footer className="modal-foot"><button onClick={() => setNested(false)}>Back to review</button></footer>
    </Modal>}
  </>;
}

function TableChecks() {
  return <Modal title="Customer and transaction records" wide="preview" onClose={() => {}}>
    <div className="modal-body">
      <div className="table-wrap">
        <table className="cq-table">
          <thead><tr>{["Customer", "Request", "Status", "Cash flow", "Term", "Drawdown", "Allocation", "Reference", "Amount"].map((title) => <th key={title}><button><span>{title}</span></button></th>)}</tr></thead>
          <tbody><tr>
            <td><span className="cq-identity"><span>Example Infrastructure Holdings Private Limited</span></span></td>
            <td><button className="cq-sapno table-link">1000000035</button></td>
            <td><span className="badge green">Approved</span></td>
            <td><span className="rc-flow-tag not-invoiced">Not invoiced</span></td>
            <td><span className="ld-pill blue">5+ YR</span></td>
            <td><button className="button small ld-add">Drawdown</button></td>
            <td><button className="rc-row-action">Allocate</button></td>
            <td><small className="mono">700000071</small></td>
            <td><input aria-label="Receipt amount" readOnly value="10,00,000.00" /></td>
          </tr></tbody>
        </table>
      </div>
    </div>
  </Modal>;
}

createRoot(document.getElementById("root")).render(new URLSearchParams(location.search).has("grid") ? <TableChecks /> : <DialogChecks />);
