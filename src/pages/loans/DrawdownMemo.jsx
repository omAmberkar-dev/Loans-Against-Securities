/*
 * The Drawdown Memo on a drawdown, for maker and checker alike (human, 2026-10-15), as the
 * Sanction Memo is on an application (SanctionMemo.jsx): a button that shows the memo
 * (drawdownMemo.js) in a viewer with Download. Before the checker's approval it says the
 * drawdown is pending and names the Drawdown Request No.; once approved, SAP's Drawdown No
 * (the TRM deal). Product Type's name is SAP's (its drawdown product types,
 * loanService.js); if SAP cannot say it, the code alone is shown.
 */
import React, { useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { PdfViewer } from "../../components/PdfViewer.jsx";
import { SignOffTrail } from "../../components/SignOffTrail.jsx";
import { drawdownMemoFileName, drawdownMemoOf, drawdownMemoPdf } from "./drawdownMemo.js";
import { loadProductTypes } from "./loanService.js";

async function productTypeName(code) {
  if (!code) return "";
  try {
    return (await loadProductTypes()).find((p) => p.value === code)?.description || "";
  } catch {
    return "";
  }
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/* `d`: the drawdown in GET /api/sap/drawdowns' shape (drawdownOfRequest makes it from a request). */
export function DrawdownMemoButton({ d }) {
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  async function show() {
    setBusy(true);
    try {
      const memo = drawdownMemoOf(d, { productTypeName: await productTypeName(d.productType), today: today() });
      const url = URL.createObjectURL(new Blob([drawdownMemoPdf(memo)], { type: "application/pdf" }));
      setOpen({ url, name: drawdownMemoFileName(memo), drawdownNo: memo.drawdownNo, rejected: memo.status === "Rejected", signOff: memo.signOff });
    } finally {
      setBusy(false);
    }
  }
  function close() {
    URL.revokeObjectURL(open.url);
    setOpen(null);
  }
  return (
    <>
      <Button secondary onClick={show} disabled={busy} aria-busy={busy || undefined}>
        <FileText size={14} />
        Drawdown memo
      </Button>
      {open && (
        <PdfViewer
          title="Drawdown Memo"
          subtitle={
            open.drawdownNo
              ? `Drawdown No ${open.drawdownNo}`
              : open.rejected
                ? "Rejected: SAP gives no Drawdown No"
                : "Pending approval: SAP gives the Drawdown No when the checker approves"
          }
          url={open.url}
          fileName={open.name}
          onClose={close}
        >
          <SignOffTrail signOff={open.signOff} />
        </PdfViewer>
      )}
    </>
  );
}
