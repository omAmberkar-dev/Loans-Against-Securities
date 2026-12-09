import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SearchSelect } from "./Combo.jsx";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ChevronDown, Columns3, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { Modal } from "./Modal.jsx";
import {
  isAmount,
  layoutColumns,
  normalizeLayout,
  readLayouts,
  required,
  saveLayout,
  storageKey,
  UNITS,
} from "../tables/layout.js";
import { loadServerLayouts, onServerLayouts, saveServerStandard, saveServerTable, serverReady, serverStandard, serverTable } from "../tables/layoutStore.js";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { can } from "../utils/authorizations.js";
import "../styles/tableLayouts.css";

/* The layout last chosen on a table, in this browser (the server keeps it per user too). */
const selectedKey = (id) => `las-table-layout-selected-v1:${id}`;
const storage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
/* Writes the browser's copy of a table's layouts and choice; never throws. */
function keepLocal(id, layouts, selected) {
  try {
    storage()?.setItem(storageKey(id), JSON.stringify(layouts));
    if (selected !== undefined) storage()?.setItem(selectedKey(id), selected || "");
  } catch {
    // Storage full or blocked: the server's copy remains.
  }
}

export function useTableLayout(id, cols, defaults = {}) {
  const key = `${id}:${cols.map((c) => c.key).join("|")}`;
  /* The layout built from `input`. Where the user has no layout of their own (no input), the standard
     layout's density and unit fill in (2026-11-23); a saved layout keeps its own. */
  const build = (input) => {
    const layout = normalizeLayout(input, cols, defaults);
    const s = serverStandard();
    return input || !s ? layout : { ...layout, density: s.density, unit: s.unit };
  };
  /* The table's layouts and the one to open with: the user's on the server once read (human,
     2026-11-05: layouts must stay saved), else the browser's copy. It opens with the layout last
     chosen, else the one marked default. */
  const load = () => {
    const server = serverTable(id);
    let local = [],
      error = "";
    try {
      local = storage() ? readLayouts(storage(), id) : [];
    } catch (e) {
      error = e.message || "Browser storage is unavailable.";
    }
    const saved = server ? server.layouts || [] : local;
    let chosen = server ? server.selected : null;
    if (chosen == null) {
      try {
        chosen = storage()?.getItem(selectedKey(id));
      } catch {
        chosen = null;
      }
    }
    const entry = (chosen && saved.find((x) => x.name === chosen)) || saved.find((x) => x.isDefault);
    // Layouts this browser kept before the server did: copied up once, so none is lost.
    if (serverReady() && !server && local.length) saveServerTable(id, local, entry?.name || "").catch(() => {});
    return { saved, error, entry };
  };
  const initial = useRef(null);
  if (!initial.current) initial.current = load();
  const [saved, setSaved] = useState(initial.current.saved);
  const [error, setError] = useState(initial.current.error);
  const [selected, setSelected] = useState(initial.current.entry?.name || "");
  const [value, setValue] = useState(() =>
    build(initial.current.entry?.layout),
  );
  const [custom, setCustom] = useState(!!initial.current.entry);
  const touched = useRef(false);
  const reset = () => {
    const data = load();
    setSaved(data.saved);
    setError(data.error);
    setSelected(data.entry?.name || "");
    setValue(build(data.entry?.layout));
    setCustom(!!data.entry);
  };
  const previous = useRef(id);
  useEffect(() => {
    if (previous.current === id) return;
    previous.current = id;
    touched.current = false;
    reset();
  }, [id]);
  // The server's layouts, once read: applied unless the user has already changed this table.
  useEffect(() => {
    const off = onServerLayouts(() => {
      if (!touched.current) reset();
    });
    if (!serverReady()) loadServerLayouts();
    return off;
  }, [id]);
  /* Saves the table's layouts and choice: the browser's copy and the user's on the server. */
  const persist = (layouts, chosen) => {
    keepLocal(id, layouts, chosen);
    saveServerTable(id, layouts, chosen).catch((e) => setError(`Layout was saved in this browser only: ${e.message}`));
  };
  const standard = build(null);
  const layout = build(custom ? value : null);
  const baseline = selected
    ? normalizeLayout(
        saved.find((x) => x.name === selected)?.layout,
        cols,
        defaults,
      )
    : standard;
  const changed = JSON.stringify(layout) !== JSON.stringify(baseline);
  const apply = (next) => {
    touched.current = true;
    setCustom(true);
    setValue(normalizeLayout(next, cols, defaults));
  };
  const choose = (name, { keep = true } = {}) => {
    touched.current = true;
    // The choice is remembered: the table opens with it next time.
    if (keep) persist(saved, name);
    setSelected(name);
    setCustom(!!name);
    setValue(build(saved.find((x) => x.name === name)?.layout));
  };
  const save = (entry) => {
    try {
      // Read immediately before writing so another open table/tab's saves are preserved.
      // Saved on the latest list: the server's once read, else this browser's.
      const current = serverTable(id)?.layouts || (storage() ? readLayouts(storage(), id) : saved);
      const memory = { setItem() {} };
      const next = saveLayout(
        memory,
        id,
        current,
        {
          ...entry,
          layout: normalizeLayout(entry.layout || layout, cols, defaults),
        },
      );
      persist(next, entry.name.trim());
      setSaved(next);
      setSelected(entry.name.trim());
      apply(entry.layout || layout);
      setError("");
      return true;
    } catch (e) {
      setError(`Layout was not saved: ${e.message}`);
      return false;
    }
  };
  const remove = () => {
    try {
      const next = (serverTable(id)?.layouts || saved).filter(
        (x) => x.name !== selected,
      );
      persist(next, "");
      setSaved(next);
      choose("", { keep: false });
      setError("");
      return true;
    } catch (e) {
      setError(`Layout was not deleted: ${e.message}`);
      return false;
    }
  };
  const sortBy = (col) =>
    apply({
      ...layout,
      sort: [
        {
          col,
          desc: layout.sort[0]?.col === col ? !layout.sort[0].desc : false,
        },
      ],
    });
  return {
    id,
    key,
    cols,
    layout,
    standard,
    shown: layoutColumns(cols, layout),
    saved,
    selected,
    changed,
    error,
    setError,
    apply,
    choose,
    save,
    remove,
    sortBy,
  };
}

/* The layout chooser: one dropdown (Standard, then the saved layouts, and "+ Add layout" at its foot) with a pencil beside it
   that edits the layout in view. Closes on a click outside or Escape. */
function LayoutPicker({ c, onAdd, onEdit }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(null);
  const ref = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  // The menu is drawn on the page, beside the trigger, so no table toolbar or panel can clip it.
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    setAt({ top: r.bottom + 6, left: r.left, anchor: { top: r.top, bottom: r.bottom } });
  }, [open]);
  // Kept on the screen: shifted in from the right edge, and opened above the button when there is no room below.
  useLayoutEffect(() => {
    if (!at || !menu.current) return;
    const m = menu.current.getBoundingClientRect(),
      pad = 8;
    let left = Math.max(pad, Math.min(at.left, window.innerWidth - m.width - pad));
    let top = at.top;
    if (top + m.height > window.innerHeight - pad) top = Math.max(pad, at.anchor.top - m.height - 6);
    if (left !== at.left || top !== at.top) setAt({ ...at, left, top });
  }, [at]);
  useEffect(() => {
    if (!open) return;
    const outside = (e) => ref.current && !ref.current.contains(e.target) && !menu.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const chosen = c.saved.find((x) => x.name === c.selected);
  const pick = (name) => {
    c.choose(name);
    setOpen(false);
  };
  return (
    <div className="layout-picker" ref={ref}>
      <span className="layout-picker-label">Layout</span>
      <button ref={trigger} type="button" className="layout-picker-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>
          {chosen ? chosen.name : "Standard"}
          {chosen?.isDefault ? " (default)" : ""}
        </span>
        <ChevronDown size={14} />
      </button>
      {open && createPortal(
        <ul ref={menu} role="listbox" className="layout-picker-menu" style={at ? { top: at.top, left: at.left } : undefined}>
          {[{ name: "", label: "Standard" }, ...c.saved.map((x) => ({ name: x.name, label: `${x.name}${x.isDefault ? " (default)" : ""}` }))].map((x) => (
            <li key={x.name || "standard"} role="option" aria-selected={(c.selected || "") === x.name} className="layout-picker-row">
              <button type="button" className="layout-picker-pick" onClick={() => pick(x.name)}>
                {x.label}
              </button>
              <button
                type="button"
                className="layout-picker-edit"
                aria-label={`Edit layout ${x.label}`}
                data-tip="Change this layout"
                onClick={() => {
                  pick(x.name);
                  onEdit();
                }}
              >
                <Pencil size={13} />
              </button>
            </li>
          ))}
          <li className="layout-picker-add">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onAdd();
              }}
            >
              <Plus size={14} /> Add layout
            </button>
          </li>
        </ul>
      , document.body)}
    </div>
  );
}

/* `inline`: the controls sit in the table's own toolbar row (Table's `compact`), not a bar of their own. */
export function LayoutToolbar({ control: c, grouping = true, units = true, inline = false, rowsPerPage }) {
  const [dialog, setDialog] = useState("");
  const [draft, setDraft] = useState(null);
  // Only an admin sets the standard every table opens with (2026-11-23).
  const { user } = useWorkspace();
  const admin = can(user, "tableStandard");
  const setStandard = async () => {
    if (!window.confirm("Make this layout's density and unit, and this table's rows per page, the standard for every table? Tables a user has customised keep their own layout.")) return;
    try {
      await saveServerStandard({ density: c.layout.density, unit: c.layout.unit, ...(rowsPerPage ? { pageSize: rowsPerPage } : {}) });
    } catch (e) {
      window.alert(`The standard layout was not saved: ${e.message}`);
    }
  };
  const close = () => {
    setDialog("");
    setDraft(null);
  };
  return (
    <>
      <div className={"table-layoutbar" + (inline ? " inline" : "")} aria-label="Table layout controls">
        <LayoutPicker c={c} onAdd={() => setDialog("save")} onEdit={() => setDialog("change")} />
        {admin && (
          <button type="button" className="button secondary small" onClick={setStandard}>
            Set as standard
          </button>
        )}
        {c.selected && (
          <button
            type="button"
            className="icon-button"
            aria-label="Delete layout"
            onClick={() => setDialog("delete")}
          >
            <Trash2 size={14} />
          </button>
        )}
        {c.layout.unit !== "actual" && (
          <span className="layout-unit">
            Amounts in{" "}
            {UNITS.find((u) => u.id === c.layout.unit)?.label.toLowerCase()}
          </span>
        )}
      </div>
      {c.error && (
        <p className="layout-error" role="alert">
          {c.error}
        </p>
      )}
      {dialog === "change" && (
        <ChangeLayout
          control={c}
          grouping={grouping}
          units={units}
          onClose={close}
          onSave={(next) => {
            setDraft(next);
            setDialog("save");
          }}
        />
      )}
      {dialog === "save" && (
        <SaveLayout control={c} draft={draft} onClose={close} />
      )}
      {dialog === "delete" && (
        <Modal
          title="Delete layout"
          subtitle={c.selected}
          onClose={close}
          band={false}
        >
          <div className="modal-body">
            Delete this saved layout from this browser?
          </div>
          <footer className="modal-foot">
            <button type="button" className="button secondary" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="button danger"
              onClick={() => c.remove() && close()}
            >
              Delete layout
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

function ChangeLayout({ control: c, onClose, onSave, grouping, units }) {
  const [draft, setDraft] = useState(c.layout),
    [tab, setTab] = useState("Displayed Columns"),
    [drag, setDrag] = useState("");
  const patch = (x) => setDraft((d) => ({ ...d, ...x }));
  const setColumns = (columns) => patch({ columns });
  const toggle = (key) => {
    const col = c.cols.find((x) => x.key === key);
    if (required(col)) return;
    setColumns(
      draft.columns.includes(key)
        ? draft.columns.length > 1
          ? draft.columns.filter((k) => k !== key)
          : draft.columns
        : [...draft.columns, key],
    );
  };
  const move = (key, delta) => {
    const a = [...draft.columns],
      i = a.indexOf(key),
      j = Math.max(0, Math.min(a.length - 1, i + delta));
    a.splice(i, 1);
    a.splice(j, 0, key);
    setColumns(a);
  };
  const options = c.cols.filter((x) => !required(x));
  const tabs = [
    "Displayed Columns",
    "Headers",
    "Sort Order",
    ...(grouping ? ["Subtotals"] : []),
    "Display",
  ];
  return (
    <Modal
      title="Change Layout"
      subtitle="Choose columns, order, headings and display settings"
      wide="review"
      onClose={onClose}
    >
      <div className="layout-tabs" role="tablist" aria-label="Layout settings">
        {tabs.map((t) => (
          <button
            type="button"
            key={t}
            id={`layout-tab-${t.replaceAll(" ", "")}`}
            role="tab"
            aria-selected={tab === t}
            aria-controls="layout-settings"
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <div
        className="modal-body layout-settings"
        role="tabpanel"
        id="layout-settings"
        aria-labelledby={`layout-tab-${tab.replaceAll(" ", "")}`}
      >
        {tab === "Displayed Columns" && (
          <>
            <p className="muted">
              Drag displayed columns to reorder, or use the arrows. Required
              workflow controls stay visible.
            </p>
            <div className="layout-column-lists">
              <section>
                <h3>Displayed Columns ({draft.columns.length})</h3>
                <ul aria-label="Displayed Columns">
                  {draft.columns.map((key, i) => {
                    const col = c.cols.find((x) => x.key === key);
                    return (
                      col && (
                        <li
                          key={key}
                          draggable
                          onDragStart={() => setDrag(key)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (drag)
                              move(drag, i - draft.columns.indexOf(drag));
                            setDrag("");
                          }}
                        >
                          <label>
                            <input
                              type="checkbox"
                              checked
                              disabled={
                                required(col) || draft.columns.length === 1
                              }
                              onChange={() => toggle(key)}
                            />
                            {draft.headers[key] || col.label}
                          </label>
                          <span>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Move ${col.label} up`}
                              disabled={i === 0}
                              onClick={() => move(key, -1)}
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Move ${col.label} down`}
                              disabled={i === draft.columns.length - 1}
                              onClick={() => move(key, 1)}
                            >
                              <ArrowDown size={13} />
                            </button>
                          </span>
                        </li>
                      )
                    );
                  })}
                </ul>
              </section>
              <section>
                <h3>Column Set</h3>
                <ul aria-label="Column Set">
                  {c.cols
                    .filter((x) => !draft.columns.includes(x.key))
                    .map((col) => (
                      <li key={col.key}>
                        <label>
                          <input
                            type="checkbox"
                            checked={false}
                            onChange={() => toggle(col.key)}
                          />
                          {col.label}
                        </label>
                      </li>
                    ))}
                  {c.cols.every((x) => draft.columns.includes(x.key)) && (
                    <li className="muted">All columns are displayed.</li>
                  )}
                </ul>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setColumns(c.cols.map((x) => x.key))}
                >
                  Show all columns
                </button>
              </section>
            </div>
          </>
        )}
        {tab === "Headers" && (
          <>
            <div className="layout-help">
              <p className="muted">
                Custom headings also appear in CSV exports.
              </p>
              <button
                type="button"
                className="text-button"
                onClick={() => patch({ headers: {} })}
              >
                Reset names
              </button>
            </div>
            <div className="layout-header-fields">
              {c.cols.map((col) => (
                <label key={col.key}>
                  <span>{col.label}</span>
                  <input
                    aria-label={`Heading for ${col.label}`}
                    maxLength={60}
                    value={draft.headers[col.key] ?? col.label}
                    onChange={(e) =>
                      patch({
                        headers: {
                          ...draft.headers,
                          [col.key]: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          </>
        )}
        {tab === "Sort Order" && (
          <>
            <p className="muted">
              Sort by up to five fields in priority order. Subtotal fields are
              grouped first.
            </p>
            <div className="layout-criteria">
              {draft.sort.map((s, i) => (
                <div key={i}>
                  <span>{i + 1}.</span>
                  <SearchSelect
                    aria-label={`Sort field ${i + 1}`}
                    value={s.col}
                    onChange={(e) =>
                      patch({
                        sort: draft.sort.map((x, j) =>
                          i === j ? { ...x, col: e.target.value } : x,
                        ),
                      })
                    }
                  >
                    {options
                      .filter(
                        (x) =>
                          x.key === s.col ||
                          !draft.sort.some((y) => y.col === x.key),
                      )
                      .map((x) => (
                        <option key={x.key} value={x.key}>
                          {draft.headers[x.key] || x.label}
                        </option>
                      ))}
                  </SearchSelect>
                  <SearchSelect
                    aria-label={`Sort direction ${i + 1}`}
                    value={s.desc ? "desc" : "asc"}
                    onChange={(e) =>
                      patch({
                        sort: draft.sort.map((x, j) =>
                          i === j
                            ? { ...x, desc: e.target.value === "desc" }
                            : x,
                        ),
                      })
                    }
                  >
                    <option value="asc">Ascending</option>
                    <option value="desc">Descending</option>
                  </SearchSelect>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move sort ${i + 1} up`}
                    disabled={!i}
                    onClick={() => {
                      const a = [...draft.sort];
                      [a[i - 1], a[i]] = [a[i], a[i - 1]];
                      patch({ sort: a });
                    }}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove sort ${i + 1}`}
                    onClick={() =>
                      patch({ sort: draft.sort.filter((_, j) => i !== j) })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="button secondary small"
              disabled={
                draft.sort.length >= 5 ||
                !options.some((x) => !draft.sort.some((s) => s.col === x.key))
              }
              onClick={() =>
                patch({
                  sort: [
                    ...draft.sort,
                    {
                      col: options.find(
                        (x) => !draft.sort.some((s) => s.col === x.key),
                      ).key,
                      desc: false,
                    },
                  ],
                })
              }
            >
              Add sort field
            </button>
          </>
        )}
        {tab === "Subtotals" && (
          <>
            <p className="muted">
              Group by up to three fields. Amount columns total automatically
              within each group and across all filtered records.
            </p>
            <div className="layout-criteria">
              {draft.subtotals.map((key, i) => (
                <div key={i}>
                  <span>{i + 1}.</span>
                  <SearchSelect
                    aria-label={`Subtotal field ${i + 1}`}
                    value={key}
                    onChange={(e) =>
                      patch({
                        subtotals: draft.subtotals.map((x, j) =>
                          i === j ? e.target.value : x,
                        ),
                      })
                    }
                  >
                    {options
                      .filter(
                        (x) =>
                          !isAmount(x) &&
                          !x.numeric &&
                          (x.key === key || !draft.subtotals.includes(x.key)),
                      )
                      .map((x) => (
                        <option key={x.key} value={x.key}>
                          {draft.headers[x.key] || x.label}
                        </option>
                      ))}
                  </SearchSelect>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove subtotal ${i + 1}`}
                    onClick={() =>
                      patch({
                        subtotals: draft.subtotals.filter((_, j) => i !== j),
                      })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="button secondary small"
              disabled={
                draft.subtotals.length >= 3 ||
                !options.some(
                  (x) =>
                    !isAmount(x) &&
                    !x.numeric &&
                    !draft.subtotals.includes(x.key),
                )
              }
              onClick={() =>
                patch({
                  subtotals: [
                    ...draft.subtotals,
                    options.find(
                      (x) =>
                        !isAmount(x) &&
                        !x.numeric &&
                        !draft.subtotals.includes(x.key),
                    ).key,
                  ],
                })
              }
            >
              Add subtotal field
            </button>
          </>
        )}
        {tab === "Display" && (
          <div className="layout-display">
            {units && c.cols.some(isAmount) && (
              <label>
                Amount unit
                <SearchSelect
                  aria-label="Amount unit"
                  value={draft.unit}
                  onChange={(e) => patch({ unit: e.target.value })}
                >
                  {UNITS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </SearchSelect>
              </label>
            )}
            <label>
              Row spacing
              <SearchSelect
                aria-label="Row spacing"
                value={draft.density}
                onChange={(e) => patch({ density: e.target.value })}
              >
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable</option>
              </SearchSelect>
            </label>
            {grouping && (
              <label className="layout-check">
                <input
                  type="checkbox"
                  checked={draft.collapsed}
                  onChange={(e) => patch({ collapsed: e.target.checked })}
                />
                Show subtotal lines only (hide detail rows)
              </label>
            )}
          </div>
        )}
      </div>
      <footer className="modal-foot">
        <button
          type="button"
          className="text-button"
          onClick={() => setDraft(c.standard)}
        >
          Reset to Standard
        </button>
        <span className="layout-spacer" />
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => onSave(draft)}
        >
          Save Layout…
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            c.apply(draft);
            onClose();
          }}
        >
          Apply
        </button>
      </footer>
    </Modal>
  );
}
function SaveLayout({ control: c, draft, onClose }) {
  const [name, setName] = useState(c.selected),
    [description, setDescription] = useState(
      c.saved.find((x) => x.name === c.selected)?.description || "",
    ),
    [isDefault, setDefault] = useState(
      !!c.saved.find((x) => x.name === c.selected)?.isDefault,
    );
  const replaces = c.saved.some(
    (x) => x.name.toLowerCase() === name.trim().toLowerCase(),
  );
  return (
    <Modal
      title="Save Layout"
      subtitle="Save this view for this table in your browser"
      onClose={onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (
            c.save({ name, description, isDefault, layout: draft || c.layout })
          )
            onClose();
        }}
      >
        <div className="modal-body layout-save">
          <label>
            Layout name
            <input
              required
              maxLength={40}
              aria-label="Layout name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Description
            <input
              maxLength={60}
              aria-label="Layout description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="layout-check">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setDefault(e.target.checked)}
            />
            Use as default layout
          </label>
          {replaces && (
            <p className="notice info">
              Saving replaces the layout named “{name.trim()}”.
            </p>
          )}
          {c.error && (
            <p role="alert" className="layout-error">
              {c.error}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button" disabled={!name.trim()}>
            Save Layout
          </button>
        </footer>
      </form>
    </Modal>
  );
}
