/*
 * The sanction's agreement stage on an application (human, 2026-11-17; src/utils/sanctionAgreement.js):
 *
 *   DossierPane       the checker's Dossier before Approve: customer (SAP's business partner), sanction,
 *                     collateral and fees, as the PDF Approve will keep in SAP. Shown in the application's
 *                     pop-up beside its details, no button to open it (human, 2026-11-19: "when the checker
 *                     is approving … i must see both the dossier and even the entry")
 *   AgreementSection  after Approve: where it is (offered, signed, pledged, facility), the Dossier and
 *                     the agreement as SAP holds them, the maker's Upload signed agreement (a copy
 *                     signed on paper) and the checker's Withdraw, while the customer has not signed
 */
import React, { useEffect, useRef, useState } from "react";
import { Download, FileSignature, FileText, Upload } from "lucide-react";
import { getAgreementNotice, getCustomerDetails, getPartnerDocuments, getSanctionDocumentFile, getSanctionDocuments, resendAgreementNotice, runCommand } from "../../api/endpoints.js";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { remarks } from "../../forms/fields.js";
import { date } from "../../utils/format.js";
import { SANC_STAGE, SANC_STAGE_NEXT, SIGNED_PDF_MAX, agreementExpiry, agreementId, awaitingAgreement, sancStageLabel } from "../../utils/sanctionAgreement.js";
import { details, section } from "./detailsGrid.jsx";
import { dossierFileName, dossierOf } from "./sanctionMemo.js";
import { sanctionDossierPdf } from "./sanctionDossierPdf.js";

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const TONE = { [SANC_STAGE.offered]: "amber", [SANC_STAGE.signed]: "amber", [SANC_STAGE.pledged]: "amber", [SANC_STAGE.facility]: "green", [SANC_STAGE.declined]: "red", [SANC_STAGE.expired]: "red" };
export const SancStageBadge = ({ code }) => (sancStageLabel(code) ? <StatusBadge tone={TONE[code] || "amber"}>{sancStageLabel(code)}</StatusBadge> : null);

/* A PDF in the viewer, with Download. `file`: { url, name, title, subtitle }. */
function PdfViewer({ file, onClose }) {
  const save = () => {
    const a = Object.assign(document.createElement("a"), { href: file.url, download: file.name });
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <Modal title={file.title} subtitle={file.subtitle} onClose={onClose} wide="memo">
      <div className="modal-body">
        <iframe className="memo-frame" title={file.title} src={file.url} />
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <Button onClick={save}>
          <Download size={14} />
          Download
        </Button>
      </footer>
    </Modal>
  );
}
function useViewer() {
  const [file, setFile] = useState(null);
  const show = (blob, name, title, subtitle) => setFile({ url: URL.createObjectURL(blob), name, title, subtitle });
  const close = () => {
    if (file) URL.revokeObjectURL(file.url);
    setFile(null);
  };
  return { show, viewer: file && <PdfViewer file={file} onClose={close} /> };
}

/*
 * The checker's Dossier, on screen beside the application (proposal.jsx): what Approve keeps in SAP with
 * the agreement (sap/sanction-agreement.mjs), built as the pop-up opens and again when the application
 * changes (a reload after the maker's edit). Download saves the same PDF.
 */
export function DossierPane({ p }) {
  const { product, user } = useWorkspace();
  const [file, setFile] = useState(null); // { url, name }
  const productName = product(p.productId)?.name || "";
  useEffect(() => {
    let live = true,
      url = "";
    setFile(null);
    // The customer as SAP's business partner holds them (the name alone when SAP cannot say), and the
    // documents they provided at onboarding (null when SAP cannot say: the Dossier says so).
    Promise.all([getCustomerDetails(p.partner, { identity: true }).catch(() => ({})), getPartnerDocuments(p.partner).catch(() => null)])
      .then(([customer, documents]) => {
        if (!live) return;
        const m = dossierOf(p, { productName, today: todayIso(), customer, documents, approval: { by: user?.username || "", on: "" } });
        url = URL.createObjectURL(new Blob([sanctionDossierPdf(m)], { type: "application/pdf" }));
        setFile({ url, name: dossierFileName(p) });
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [p, productName, user?.username]);
  const save = () => {
    const a = Object.assign(document.createElement("a"), { href: file.url, download: file.name });
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <>
      <div className="dossier-review-head">
        <h3>
          <FileText size={14} aria-hidden="true" /> Sanction Dossier
        </h3>
        <Button secondary small disabled={!file} onClick={save} tip="Save the Dossier as a PDF">
          <Download size={14} />
          Download
        </Button>
      </div>
      {file ? (
        <iframe className="memo-frame" title="Sanction Dossier" src={file.url} />
      ) : (
        <p className="panel-note" role="status">
          Preparing the Dossier…
        </p>
      )}
    </>
  );
}

/* A file as base64, without its data: prefix. */
const base64Of = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });

/* After the checker's Approve: the agreement stage, its documents, and the next step. */
export function AgreementSection({ p }) {
  const { checker, data, form, maker, reload, setModal, setNotice } = useWorkspace();
  const [docs, setDocs] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const input = useRef(null);
  const { show, viewer } = useViewer();
  const shown = !!p?.sancStage || awaitingAgreement(p);
  useEffect(() => {
    if (!shown || !p.sapSrNo) return;
    let live = true;
    getSanctionDocuments(p.companyCode, p.sapSrNo).then(
      (r) => live && setDocs(r),
      (e) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [shown, p?.companyCode, p?.sapSrNo, p?.sancStage]);
  const currentId = docs?.agreement?.current ? agreementId(p.companyCode, p.sapSrNo, docs.agreement.current.version) : "";
  const [portal, setPortal] = useState(null);
  const loadPortal = () => (currentId ? getAgreementNotice(currentId).then(setPortal, () => setPortal(null)) : undefined);
  useEffect(() => {
    loadPortal();
  }, [currentId, p?.sancStage]);
  async function resend() {
    setBusy(true);
    setError("");
    try {
      await resendAgreementNotice(currentId);
      await loadPortal();
    } catch (x) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  }
  if (!shown) return null;

  const offered = p.sancStage === SANC_STAGE.offered;
  const expires = agreementExpiry(p.checkerApprovedOn);
  async function view(d) {
    try {
      show(await getSanctionDocumentFile(p.companyCode, p.sapSrNo, d.docNumber, "inline"), d.fileName, d.label, d.version ? `Version ${d.version}` : "");
    } catch (e) {
      setError(e.message);
    }
  }
  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) return setError("Upload the signed agreement as a PDF file.");
    if (file.size > SIGNED_PDF_MAX) return setError(`The signed agreement is larger than ${SIGNED_PDF_MAX / 1024 / 1024} MB.`);
    setBusy(true);
    setError("");
    try {
      const r = await runCommand("agreementSignedUpload", { id: p.id, fileName: file.name, content: await base64Of(file) });
      await reload();
      setModal(r.warning ? { type: "result", tone: "error", title: "Signed agreement saved, with a problem", lines: [r.warning] } : null);
      setNotice(r.message);
    } catch (x) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  }
  const withdraw = () =>
    form("Withdraw agreement", "agreementWithdraw", [remarks("reference", "Reason for withdrawing")], {}, { id: p.id }, undefined, undefined, undefined, undefined, "narrow");

  const a = docs?.agreement || {};
  return section(
    <>
      Agreement &amp; pledging <SancStageBadge code={p.sancStage} />
    </>,
    <>
      {SANC_STAGE_NEXT[p.sancStage] && (
        <p className="panel-note" role="status">
          Next: {SANC_STAGE_NEXT[p.sancStage]}
          {offered && expires ? `, by ${date(expires)}` : ""}.
        </p>
      )}
      {details([
        ["Approved by the checker", p.checkerApprovedOn && `${date(p.checkerApprovedOn)}${p.checkerApprovedBy ? ` by ${p.checkerApprovedBy.toLowerCase()}` : ""}`],
        ["Agreement signed", p.agreementSignedOn && date(p.agreementSignedOn)],
        ["Pledged (TPI)", p.pledgedOn && date(p.pledgedOn)],
        ["Facility No", p.sanctionNo],
      ])}
      {portal?.notice && (
        <p className="panel-note" role="status">
          Customer portal:{" "}
          {{ delivered: "told to sign the agreement", pending: "will be told shortly (retrying)", sending: "being told now", dead: `did not accept the notice (${portal.notice.lastError || "refused"}); the customer cannot see the agreement yet` }[portal.notice.state] || portal.notice.state}
          .{" "}
          {portal.notice.state === "dead" && checker && (
            <Button secondary onClick={resend} disabled={busy}>
              Send again
            </Button>
          )}
        </p>
      )}
      {portal?.renewal && (
        <p className="panel-note" role="status">
          The customer asked to renew this agreement on {date(String(portal.renewal.requestedAt).slice(0, 10))}
          {portal.renewal.note ? `: "${portal.renewal.note}"` : ""}. A person decides; nothing is renewed automatically.
        </p>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="agreement-docs">
        {[a.dossier, a.current, a.signed].filter(Boolean).map((d) => (
          <Button key={d.docNumber} secondary onClick={() => view(d)}>
            <FileText size={14} />
            {d.label}
          </Button>
        ))}
        {docs && !a.dossier && !a.current && <span className="panel-note">No documents in SAP for this application.</span>}
        {maker && offered && (
          <>
            <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={upload} />
            <Button onClick={() => input.current?.click()} loading={busy} disabled={busy} tip="The agreement the customer signed on paper (customers without a portal account)">
              <Upload size={14} />
              Upload signed agreement
            </Button>
          </>
        )}
        {checker && offered && (
          <Button warning onClick={withdraw} tip="Take the offer back before the customer signs: the application returns to the maker">
            <FileSignature size={14} />
            Withdraw agreement
          </Button>
        )}
      </div>
      {data?.agreementFlow === false && <p className="panel-note">The agreement flow is switched off in LAS (lasSanction defaults.StageProperty).</p>}
      {viewer}
    </>,
  );
}
