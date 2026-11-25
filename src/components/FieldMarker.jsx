/*
 * Mark fields for correction on a read-only copy of a record (every review's Pushback / Return). Clicking a field outlines it and opens
 * a small bubble under it for a remark; clicking a flagged field again unflags it and drops its remark.
 *   ReturnField  one field: { label, text }, with its bubble
 *   MarkGrid     a group of them: `fields` [{ key, label, text, group? }], `marks` { key: remark }, `onChange(marks)`
 * Styles: styles/portalApplication.css (.pa-rf-*).
 */
import React, { useEffect, useRef, useState } from "react";
import { XCircle } from "lucide-react";
import "../styles/portalApplication.css";

/* One field of the record as it was filled in: read-only, the latest value. Clicking the name or the value flags it (outline) and
   opens a small bubble under it for the remark; a field that cannot be flagged is not shown by the caller. */
export function ReturnField({ f, on, open, can, remark, required, invalid, onFlag, onRemark, onClear, onDone }) {
  const bubble = useRef(null);
  useEffect(() => {
    if (open) bubble.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const press = (e) => {
    if (can && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onFlag();
    }
  };
  return (
    <div className={"pa-rf-field" + (on ? " flagged" : "") + (can ? " can" : "")}>
      <div
        className="pa-rf-hit"
        role={can ? "button" : undefined}
        tabIndex={can ? 0 : undefined}
        aria-pressed={can ? on : undefined}
        title={can ? (on ? "Flagged for correction" : "Click to flag this field for correction") : "The customer cannot be asked to correct this field"}
        onClick={can ? onFlag : undefined}
        onKeyDown={press}
      >
        <span className="pa-rf-label">{f.label}</span>
        <input disabled readOnly tabIndex={-1} value={f.text} placeholder="Not provided" aria-label={f.label} />
      </div>
      {on && open && (
        <div className="pa-rf-bubble" ref={bubble} role="group" aria-label={`Remark for ${f.label}`}>
          <input
            autoFocus
            aria-label={`Remark for ${f.label}`}
            placeholder={required ? "What to correct (required)" : "What to correct (optional)"}
            aria-invalid={invalid}
            value={remark}
            onChange={(e) => onRemark(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onDone();
              }
            }}
          />
          <button type="button" className="pa-rf-x" aria-label={`Remove the flag on ${f.label}`} title="Remove the flag" onClick={onClear}>
            <XCircle size={14} />
          </button>
        </div>
      )}
      {on && !open && remark.trim() && <small className="pa-rf-note">{remark.trim()}</small>}
    </div>
  );
}

export function MarkGrid({ fields, marks, onChange }) {
  const [open, setOpen] = useState("");
  const unflag = (key) => {
    onChange(Object.fromEntries(Object.entries(marks).filter(([k]) => k !== key)));
    setOpen("");
  };
  const groups = [...new Set(fields.map((f) => f.group || ""))];
  return (
    <div className="pa-rf-cols">
      {groups.map((g) => (
        <section key={g} className="pa-rf-sec">
          {g && <h4>{g}</h4>}
          <div className="pa-rf-grid">
            {fields
              .filter((f) => (f.group || "") === g)
              .map((f) => (
                <ReturnField
                  key={f.key}
                  f={f}
                  can
                  on={f.key in marks}
                  open={open === f.key}
                  remark={marks[f.key] ?? ""}
                  required={false}
                  invalid={false}
                  onFlag={() => (f.key in marks ? unflag(f.key) : (onChange({ ...marks, [f.key]: "" }), setOpen(f.key)))}
                  onRemark={(v) => onChange({ ...marks, [f.key]: v })}
                  onClear={() => unflag(f.key)}
                  onDone={() => setOpen("")}
                />
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
