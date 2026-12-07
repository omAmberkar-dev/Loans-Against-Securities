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
import { SearchSelect } from "../../components/Combo.jsx";
import { Download, Eye, FileText, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import {
  getCustomerDocumentChecklist, getCustomerDocumentFile, getCustomerDocumentTypes, getCustomerDocuments, removeCustomerDocument, replaceCustomerDocument,
  uploadCustomerDocument,
} from "../../api/endpoints.js";
import { LOCKED_MESSAGE, documentsLocked, maxFiles, typeLabel } from "../../../server/services/customer-document-rules.mjs";
import { labelOfType } from "../../../server/services/document-requirements.mjs";
import { DOCUMENT_ACCEPT, documentProblem } from "../../../server/services/vendor-request-rules.mjs";
import { formatFileSize } from "./vendorRequest/formatters.js";
import { Skeleton } from "../../components/Skeleton.jsx";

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

/* The customer record's Supporting Documents, grouped by whom they are about (docs/KEY-INDIVIDUALS-PLAN.md, Stage 6): the entity's
   own, each key individual's, the signatory's, banking and tax, the bank's field investigation, and "Other Documents". Under a
   group's heading: its files, then what it still lacks. `canChange` for a maker (the server checks it too). The checklist is
   LAS's own (services/document-checklist.mjs); only the customer type's identity card still blocks a request. */
const TYPE_OF_EXT = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/* `preview`: the record's Documents tab, the list beside a card showing the picked file (as a portal application's). */
export function RequestDocuments({ request, canChange = false, preview = false }) {
  const [state, setState] = useState({ loading: true });
  const [sel, setSel] = useState(null); // the document shown in the preview card
  const [shown, setShown] = useState(null); // { url, type, name } of it
  const [opening, setOpening] = useState(false);
  const files = useRef(new Map()); // docNumber -> { url, type }: each opened once
  useEffect(() => () => files.current.forEach((f) => URL.revokeObjectURL(f.url)), []);
  useEffect(() => {
    if (preview && !sel && state.records?.length) setSel(state.records[0]);
  }, [preview, sel, state.records]);
  useEffect(() => {
    if (!preview || !sel) return undefined;
    const key = String(sel.docNumber);
    if (files.current.has(key)) return setShown({ ...files.current.get(key), name: sel.fileName }), undefined;
    let live = true;
    setOpening(true);
    getCustomerDocumentFile(request.id, sel.docNumber, "inline")
      .then((blob) => {
        const ext = String(sel.fileName || "").split(".").pop().toLowerCase();
        const type = /^(image|application)\/(?!octet)/.test(blob.type) ? blob.type : TYPE_OF_EXT[ext] || blob.type;
        const f = { url: URL.createObjectURL(new Blob([blob], { type })), type };
        files.current.set(key, f);
        if (live) setShown({ ...f, name: sel.fileName });
      })
      .catch(() => live && setShown(null))
      .finally(() => live && setOpening(false));
    return () => {
      live = false;
    };
  }, [preview, sel?.docNumber]);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [choice, setChoice] = useState("");
  const input = useRef(null);
  const target = useRef(null);
  const current = useRef("");
  const locked = documentsLocked(request);
  const editable = canChange && !locked;
  const load = () => {
    const id = request.id;
    current.current = id;
    return getCustomerDocumentChecklist(id).then(
      (r) => current.current === id && setState({ checklist: r?.checklist, records: r?.records || [] }),
      (e) => current.current === id && setState({ error: e.message }),
    );
  };
  useEffect(() => {
    setState({ loading: true });
    setProblem("");
    setNotice("");
    setChoice("");
    load();
    return () => {
      current.current = "";
    };
  }, [request.id]);

  if (state.loading) return <Skeleton variant="lines" rows={3} label="Loading the documents from SAP" />;
  if (state.error)
    return (
      <div className="cq-docs-note error" role="alert">
        The documents could not be loaded from SAP: {state.error}{" "}
        <button type="button" className="cq-button" onClick={() => (setState({ loading: true }), load())}>
          <RefreshCw size={13} /> Retry
        </button>
      </div>
    );

  const { checklist, records } = state;
  const byNumber = new Map(records.map((r) => [String(r.docNumber), r]));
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
      return what.docNumber
        ? replaceCustomerDocument({ ...payload, docNumber: what.docNumber })
        : uploadCustomerDocument({ ...payload, typeId: what.typeId, holder: what.holder });
    });
  };
  const open = (doc, disposition) => openSavedDocument(request.id, doc, disposition).catch((e) => setProblem(e.message));

  /* The groups with something to show: files or missing items. Other Documents: the files that fit no group. */
  const groups = [
    ...checklist.groups.map((g) => ({ id: g.id, title: g.title, docs: g.documents, missing: g.missing, holder: g.holder, satisfied: g.satisfied, person: g.person })),
    { id: "other", title: "Other Documents", docs: checklist.otherDocuments, missing: [], holder: "" },
  ].filter((g) => g.docs.length || g.missing.length);

  /* The picker: every group's types that still have room (one file a type for a holder; "other" takes many). */
  const full = (holder, typeId) =>
    typeId !== "other" && records.some((r) => r.typeId === typeId && ((r.holder || "") === holder || (!r.holder && holder === "signatory") || (r.holder === "signatory" && !holder)));
  const options = editable
    ? checklist.typeGroups
        .filter((g) => g.id !== "fieldInvestigation")
        .map((g) => ({ ...g, types: g.types.filter((t) => !full(g.holder, t)) }))
        .filter((g) => g.types.length)
    : [];

  const list = (
    <div className="cq-docs">
      {locked && <p className="cq-docs-note">{LOCKED_MESSAGE}</p>}
      {checklist.note && <p className="cq-docs-note">{checklist.note}</p>}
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
      {groups.length === 0 && <p className="cq-docs-note">No supporting documents were uploaded with this request.</p>}
      {groups.map((g) => (
        <section key={g.id} className="cq-doc-group" data-group={g.id}>
          <h4>
            {g.title}
            {g.person && <small> · {g.person}</small>}
            <span className="cq-doc-count">{g.docs.length}</span>
          </h4>
          <ul className="cq-doc-list">
            {g.docs.map((d) => {
              const doc = byNumber.get(String(d.docNumber)) || d;
              return (
                <li
                  key={doc.docNumber}
                  className={"cq-doc" + (preview && sel && String(sel.docNumber) === String(doc.docNumber) ? " active" : "")}
                  data-type={doc.typeId}
                  onClick={preview ? () => setSel(doc) : undefined}
                  style={preview ? { cursor: "pointer" } : undefined}
                >
                  <FileText size={16} className="cq-doc-icon" aria-hidden="true" />
                  <span className="cq-doc-name">
                    <small>{labelOfType(doc.typeId)}</small>
                    <b title={doc.fileName}>{doc.fileName}</b>
                  </span>
                  <small className="cq-doc-meta">
                    {formatFileSize(doc.size)} · v{doc.docVersion}
                  </small>
                  <span className="cq-doc-actions">
                    <IconButton label="View" onClick={() => open(doc, "inline")}>
                      <Eye size={14} />
                    </IconButton>
                    <IconButton label="Download" onClick={() => open(doc, "attachment")}>
                      <Download size={14} />
                    </IconButton>
                    {editable && (
                      <IconButton label={busy === doc.docNumber ? "Replacing…" : "Replace"} disabled={!!busy} onClick={() => pick({ key: doc.docNumber, docNumber: doc.docNumber })}>
                        <Upload size={14} />
                      </IconButton>
                    )}
                    {editable && (
                      <IconButton
                        label="Remove"
                        danger
                        disabled={!!busy}
                        onClick={() => {
                          if (window.confirm(`Remove ${doc.fileName} from this request? SAP keeps the file, flagged for deletion.`))
                            run(doc.docNumber, () => removeCustomerDocument(request.id, doc.docNumber));
                        }}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    )}
                  </span>
                </li>
              );
            })}
            {g.missing.map((m) => (
              <li key={`missing-${m.type || m.attribute}`} className="cq-doc cq-doc-missing">
                <FileText size={16} className="cq-doc-icon" aria-hidden="true" />
                <span className="cq-doc-name">
                  <small>Missing</small>
                  <b>{m.label}</b>
                </span>
                {editable && m.type && (
                  <span className="cq-doc-actions">
                    <button type="button" className="cq-doc-chip" disabled={!!busy} onClick={() => pick({ key: `add-${g.id}-${m.type}`, typeId: m.type, holder: g.holder })}>
                      <Plus size={12} /> {busy === `add-${g.id}-${m.type}` ? "Uploading…" : "Upload"}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {/* A maker adds a document to a group: the picker's value names the group and the type, because a type repeats per person. */}
      {options.length > 0 && (
        <div className="cq-doc-add">
          <label>
            <span>Add:</span>
            <SearchSelect value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Document type and whose it is">
              <option value="">Choose a document…</option>
              {options.map((g) => (
                <optgroup key={g.id} label={g.title}>
                  {g.types.map((t) => (
                    <option key={`${g.id}|${t}`} value={`${g.id}|${t}`}>
                      {labelOfType(t)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </SearchSelect>
          </label>
          <button
            type="button"
            className="cq-doc-chip"
            disabled={!!busy || !choice}
            onClick={() => {
              const [groupId, typeId] = choice.split("|");
              const g = checklist.typeGroups.find((x) => x.id === groupId);
              if (g) pick({ key: `add-${choice}`, typeId, holder: g.holder });
            }}
          >
            <Plus size={12} /> Choose file and upload
          </button>
        </div>
      )}
    </div>
  );
  if (!preview) return list;
  return (
    <div className="pa-docs">
      <div className="pa-card pa-doc-table pa-doc-list">{list}</div>
      <div className="pa-card pa-doc-view">
        <header>
          <span className="pa-doc-icon">
            <FileText size={16} aria-hidden="true" />
          </span>
          <span className="pa-doc-title">
            <b>{sel ? labelOfType(sel.typeId) : "Preview"}</b>
            <small>{shown ? shown.name : opening ? "Opening…" : "No file selected"}</small>
          </span>
          {sel && (
            <button type="button" className="button secondary small" onClick={() => open(sel, "attachment")}>
              <Download size={14} /> Download
            </button>
          )}
        </header>
        <div className={"pa-doc-stage" + (shown && !opening ? " filled" : "")}>
          {opening && <Skeleton variant="form" rows={4} label="Opening the document" />}
          {!opening && shown && (/^image\//.test(shown.type) ? <img src={shown.url} alt={shown.name} /> : <iframe title={shown.name} src={shown.url} />)}
          {!opening && !shown && (
            <div className="pa-doc-empty">
              <FileText size={26} aria-hidden="true" />
              <b>No Document to Preview</b>
              <small>Pick a document on the left to see it here.</small>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* A small square button showing only its icon; its name is the tooltip and the accessible label. */
const IconButton = ({ label, danger, children, ...props }) => (
  <button type="button" className={danger ? "cq-icon-btn danger" : "cq-icon-btn"} aria-label={label} title={label} {...props}>
    {children}
  </button>
);
