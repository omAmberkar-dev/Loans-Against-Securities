/*
 * A customer request's supporting documents, stored in SAP: the files in SAP DMS, their link to the
 * request in ZFS_LAS_WEB_T017 (server: integrations/sap/customer-documents.mjs). The document
 * types are SAP's, those of DMS category C67 (getCustomerDocumentTypes), all optional.
 *
 *  - useDocumentDraft / applyDocumentChanges: the Request customer account form (step 3). What the
 *    maker picks, replaces or removes stays in the browser as a draft, { [type code]: entries },
 *    until Send request (or Reapply) has the request's id from SAP; applyDocumentChanges then
 *    sends each change on its own, so one failed file never fails the request or the others, and
 *    what failed stays in the draft to be sent again (Retry). An entry is
 *      { key, file }                  a new file, to upload
 *      { key, saved }                 a document already in SAP, unchanged
 *      { key, saved, file }           a document in SAP replaced by `file` (a new DMS version)
 *      { key, saved, remove: true }   a document in SAP to remove
 *  - RequestDocuments: the documents of a saved request (the customer record's Supporting
 *    Documents tab): View and Download for everyone; a maker's Upload, Replace and Remove go to
 *    SAP at once, until the request is approved or rejected (documentsLocked).
 * View opens only PDFs and images (INLINE_TYPES), the only types LAS uploads.
 */
import React, { useEffect, useRef, useState } from "react";
import { Download, Eye, FileText, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import {
  getCustomerDocumentFile, getCustomerDocumentTypes, getCustomerDocuments, removeCustomerDocument, replaceCustomerDocument,
  uploadCustomerDocument,
} from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { LOCKED_MESSAGE, documentsLocked, maxFiles, typeLabel } from "../../../server/services/customer-document-rules.mjs";
import { DOCUMENT_ACCEPT, documentProblem } from "../../../server/services/vendor-request-rules.mjs";
import { formatFileSize } from "./vendorRequest/formatters.js";

let lastKey = 0;
export const newKey = () => `new-${++lastKey}`;
/* SAP's documents as draft entries, by type. */
export const draftFromRecords = (records) =>
  (records || []).reduce((all, r) => ({ ...all, [r.docType]: [...(all[r.docType] || []), { key: `sap-${r.docNumber}`, saved: r }] }), {});
/* The entries still shown (not marked for removal). */
export const shownEntries = (entries) => (entries || []).filter((e) => !e.remove);
/* What an entry asks of SAP: "remove", "replace", "upload", or "" for nothing. */
export const entryChange = (e) => (e.saved && e.remove ? "remove" : e.saved && e.file ? "replace" : !e.saved && e.file ? "upload" : "");
export const pendingChanges = (documents) => Object.values(documents || {}).flat().filter(entryChange).length;

export function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(new Error(`${file.name} could not be read. Pick it again.`));
    reader.readAsDataURL(file);
  });
}
const filePayload = async (requestId, file) => ({ requestId, fileName: file.name, size: file.size, content: await readBase64(file) });

/*
 * The draft's changes, sent to SAP for request `requestId`: removals first (they free a type's
 * places), then replacements, then uploads, one call each. Returns the draft as it now is (what
 * was sent is SAP's; what failed is kept as it was), what was done and what failed.
 */
export async function applyDocumentChanges(requestId, documents, types) {
  const ORDER = { remove: 0, replace: 1, upload: 2 };
  const todo = Object.entries(documents || {})
    .flatMap(([code, entries]) => entries.map((e) => ({ code, e, change: entryChange(e) })))
    .filter((x) => x.change)
    .sort((a, b) => ORDER[a.change] - ORDER[b.change]);
  const after = new Map(),
    done = [],
    failed = [];
  for (const { code, e, change } of todo) {
    const item = { key: e.key, label: typeLabel(types, code), fileName: e.file?.name || e.saved?.fileName || "", change };
    try {
      if (change === "remove") {
        const r = await removeCustomerDocument(requestId, e.saved.docNumber);
        after.set(e.key, null);
        done.push({ ...item, warning: r.warning || "" });
      } else {
        const payload = await filePayload(requestId, e.file);
        const r = change === "replace" ? await replaceCustomerDocument({ ...payload, docNumber: e.saved.docNumber }) : await uploadCustomerDocument({ ...payload, docType: code });
        after.set(e.key, { key: `sap-${r.record.docNumber}`, saved: r.record });
        done.push(item);
      }
    } catch (err) {
      failed.push({ ...item, reason: err.message });
    }
  }
  const next = {};
  for (const [code, entries] of Object.entries(documents || {})) {
    const kept = entries.flatMap((e) => (after.has(e.key) ? (after.get(e.key) ? [after.get(e.key)] : []) : [e]));
    if (kept.length) next[code] = kept;
  }
  return { documents: next, done, failed };
}

/* The form's documents: SAP's types, and the draft (a returned request's saved documents first).
   `types` is null until SAP answers; `error` says why it did not. */
export function useDocumentDraft(requestId) {
  const [types, setTypes] = useState(null);
  const [error, setError] = useState("");
  const [documents, setDocuments] = useState({});
  const alive = useRef(true);
  const load = () => {
    setError("");
    Promise.all([getCustomerDocumentTypes(), requestId ? getCustomerDocuments(requestId) : { records: [] }]).then(
      ([t, d]) => {
        if (!alive.current) return;
        setTypes(t?.types || []);
        setDocuments(draftFromRecords(d?.records));
      },
      (e) => alive.current && setError(e.message),
    );
  };
  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
    };
  }, [requestId]);
  const setEntries = (code, entries) =>
    setDocuments((current) => {
      const next = { ...current };
      if (entries.length) next[code] = entries;
      else delete next[code];
      return next;
    });
  return { types, error, retry: load, documents, setDocuments, setEntries, reset: () => setDocuments({}) };
}

/* A saved document's file, opened in a tab (View, PDFs and images) or saved (Download). */
export async function openSavedDocument(requestId, doc, disposition) {
  // The tab is opened at once, inside the click, so the browser does not block it as a pop-up;
  // the file is put in it once SAP has sent it (human, 2026-11-02).
  const tab = disposition === "inline" ? window.open("", "_blank") : null;
  let blob;
  try {
    blob = await getCustomerDocumentFile(requestId, doc.docNumber, disposition);
  } catch (e) {
    tab?.close();
    throw e;
  }
  const url = URL.createObjectURL(blob);
  if (disposition === "inline") {
    if (tab) tab.location.href = url;
    else window.open(url, "_blank", "noopener");
  } else {
    const a = document.createElement("a");
    a.href = url;
    a.download = doc.fileName || `document-${doc.docNumber}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* The types SAP lists, then any code a saved document has that SAP no longer lists. */
const typesWithRecords = (types, records) => [
  ...types,
  ...[...new Set(records.map((r) => r.docType))].filter((code) => !types.some((t) => t.code === code)).map((code) => ({ code, label: code, max: maxFiles(code), retired: true })),
];

/* The customer record's Supporting Documents: `canChange` for a maker (the server checks it too). */
export function RequestDocuments({ request, canChange = false }) {
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef(null);
  const target = useRef(null);
  const current = useRef("");
  const locked = documentsLocked(request);
  const editable = canChange && !locked;
  const load = () => {
    const id = request.id;
    current.current = id;
    return Promise.all([getCustomerDocumentTypes(), getCustomerDocuments(id)]).then(
      ([t, d]) => current.current === id && setState({ types: t?.types || [], records: d?.records || [] }),
      (e) => current.current === id && setState({ error: e.message }),
    );
  };
  useEffect(() => {
    setState({ loading: true });
    setProblem("");
    setNotice("");
    load();
    return () => {
      current.current = "";
    };
  }, [request.id]);

  if (state.loading)
    return (
      <p className="cq-docs-note">
        <Loader /> Loading the documents from SAP…
      </p>
    );
  if (state.error)
    return (
      <div className="cq-docs-note error" role="alert">
        The documents could not be loaded from SAP: {state.error}{" "}
        <button type="button" className="cq-button" onClick={() => (setState({ loading: true }), load())}>
          <RefreshCw size={13} /> Retry
        </button>
      </div>
    );

  const run = async (key, action) => {
    setBusy(key);
    setProblem("");
    setNotice("");
    try {
      const r = await action();
      if (r?.warning) setNotice(r.warning);
      await load();
    } catch (e) {
      setProblem(e.message);
    } finally {
      setBusy("");
    }
  };
  const pick = (what) => {
    target.current = what;
    input.current?.click();
  };
  const picked = (file) => {
    const what = target.current;
    if (!file || !what) return;
    const bad = documentProblem(file);
    if (bad) return setProblem(bad);
    run(what.key, async () => {
      const payload = await filePayload(request.id, file);
      return what.docNumber ? replaceCustomerDocument({ ...payload, docNumber: what.docNumber }) : uploadCustomerDocument({ ...payload, docType: what.code });
    });
  };
  const open = (doc, disposition) => openSavedDocument(request.id, doc, disposition).catch((e) => setProblem(e.message));
  const rows = typesWithRecords(state.types, state.records);
  const addable = editable ? rows.filter((t) => !t.retired && state.records.filter((r) => r.docType === t.code).length < t.max) : [];

  return (
    <div className="cq-docs">
      {locked && <p className="cq-docs-note">{LOCKED_MESSAGE}</p>}
      {problem && (
        <p className="cq-docs-note error" role="alert">
          {problem}
        </p>
      )}
      {notice && (
        <p className="cq-docs-note" role="status">
          {notice}
        </p>
      )}
      <input
        ref={input}
        type="file"
        accept={DOCUMENT_ACCEPT}
        hidden
        tabIndex={-1}
        onChange={(e) => {
          picked(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {/* Only the files the request has, one line each, with small icon buttons (human, 2026-10-30). */}
      {state.records.length === 0 ? (
        <p className="cq-docs-note">No supporting documents were uploaded with this request.</p>
      ) : (
        <ul className="cq-doc-list">
          {rows.flatMap((t) =>
            state.records
              .filter((r) => r.docType === t.code)
              .map((d) => (
                <li key={d.docNumber} className="cq-doc" data-type={t.code}>
                  <FileText size={16} className="cq-doc-icon" aria-hidden="true" />
                  <span className="cq-doc-name">
                    <small>{t.label}</small>
                    <b title={d.fileName}>{d.fileName}</b>
                  </span>
                  <small className="cq-doc-meta">
                    {formatFileSize(d.size)} · v{d.docVersion}
                  </small>
                  <span className="cq-doc-actions">
                    <IconButton label="View" onClick={() => open(d, "inline")}>
                      <Eye size={14} />
                    </IconButton>
                    <IconButton label="Download" onClick={() => open(d, "attachment")}>
                      <Download size={14} />
                    </IconButton>
                    {editable && !t.retired && (
                      <IconButton
                        label={busy === d.docNumber ? "Replacing…" : "Replace"}
                        disabled={!!busy}
                        onClick={() => pick({ key: d.docNumber, docNumber: d.docNumber })}
                      >
                        <Upload size={14} />
                      </IconButton>
                    )}
                    {editable && (
                      <IconButton
                        label="Remove"
                        danger
                        disabled={!!busy}
                        onClick={() => {
                          if (window.confirm(`Remove ${d.fileName} from this request? SAP keeps the file, flagged for deletion.`))
                            run(d.docNumber, () => removeCustomerDocument(request.id, d.docNumber));
                        }}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    )}
                  </span>
                </li>
              )),
          )}
        </ul>
      )}
      {/* A maker adds a file to any type that still has room. */}
      {addable.length > 0 && (
        <div className="cq-doc-add">
          <span>Add:</span>
          {addable.map((t) => (
            <button
              key={t.code}
              type="button"
              className="cq-doc-chip"
              data-type={t.code}
              disabled={!!busy}
              onClick={() => pick({ key: `add-${t.code}`, code: t.code })}
            >
              <Plus size={12} /> {busy === `add-${t.code}` ? "Uploading…" : t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* A small square button showing only its icon; its name is the tooltip and the accessible label. */
const IconButton = ({ label, danger, children, ...props }) => (
  <button type="button" className={danger ? "cq-icon-btn danger" : "cq-icon-btn"} aria-label={label} title={label} {...props}>
    {children}
  </button>
);
