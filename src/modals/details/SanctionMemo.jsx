/*
 * The Sanction Memo on an application, for maker and checker alike (human, 2026-10-15):
 * a button that shows the memo (sanctionMemo.js, the business's layout) in a viewer with
 * Download. Before the checker's approval it says the sanction is pending and names the
 * Request Id; once approved, SAP's Sanction No. Product Type's name is SAP's
 * (GET /api/sap/product-type); if SAP cannot say it, the code alone is shown.
 */
import { productOfLoanType } from "../../utils/productTypes.js";
import React, { useState } from "react";
import { Download, FileText } from "lucide-react";
import { getProductType } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { SignOffTrail } from "../../components/SignOffTrail.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { memoFileName, memoOf, sanctionMemoPdf } from "./sanctionMemo.js";
import { SANCTION_COLLATERAL_TYPES, securityTickers } from "../../forms/collateralMaster.js";

/* A collateral type by its name ("Equity"), as the sanction form shows it; another code as is. */
const typeName = (code) => SANCTION_COLLATERAL_TYPES.find((t) => t.code === code)?.label || code || "";

const typeNames = new Map();
/* SAP's name for the code, else LAS's own Product Type name (human, 2026-11-12). */
async function productTypeName(code) {
  if (!code) return "";
  const own = productOfLoanType(code)?.label || "";
  if (!typeNames.has(code)) {
    try {
      typeNames.set(code, (await getProductType(code)).name || own);
    } catch {
      return own;
    }
  }
  return typeNames.get(code);
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function SanctionMemoButton({ p }) {
  const { product } = useWorkspace();
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  async function show() {
    setBusy(true);
    try {
      // FSDB's tickers of the collateral's ISINs (names alone when FSDB cannot say).
      const lines = p.collateralLines || [];
      const tickers = lines.length ? await securityTickers(lines) : new Map();
      const memo = memoOf(p, { productName: product(p.productId)?.name || "", productTypeName: await productTypeName(p.loanType), today: today(), typeName, tickers });
      const url = URL.createObjectURL(new Blob([sanctionMemoPdf(memo)], { type: "application/pdf" }));
      setOpen({ url, name: memoFileName(memo), approved: !!memo.sanctionNo, sanctionNo: memo.sanctionNo, signOff: memo.signOff });
    } finally {
      setBusy(false);
    }
  }
  function close() {
    URL.revokeObjectURL(open.url);
    setOpen(null);
  }
  function save() {
    const a = Object.assign(document.createElement("a"), { href: open.url, download: open.name });
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  return (
    <>
      <Button secondary onClick={show} disabled={busy} aria-busy={busy || undefined}>
        <FileText size={14} />
        Sanction memo
      </Button>
      {open && (
        <Modal
          title="Sanction Memo"
          subtitle={open.approved ? `Sanction No ${open.sanctionNo}` : "Pending approval: SAP gives the Sanction No when the checker approves"}
          onClose={close}
          // A portrait PDF: as wide as its page reads, not the full width (human, 2026-11-03).
          wide="memo"
        >
          <div className="modal-body">
            <SignOffTrail signOff={open.signOff} />
            <iframe className="memo-frame" title="Sanction Memo" src={open.url} />
          </div>
          <footer className="modal-foot">
            <Button secondary onClick={close}>
              Close
            </Button>
            <Button onClick={save}>
              <Download size={14} />
              Download
            </Button>
          </footer>
        </Modal>
      )}
    </>
  );
}
