import React, { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Columns3, Save, Trash2 } from "lucide-react";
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
import "../styles/tableLayouts.css";

export function useTableLayout(id, cols, defaults = {}) {
  const key = `${id}:${cols.map((c) => c.key).join("|")}`;
  const load = () => {
    try {
      return { saved: readLayouts(window.localStorage, id), error: "" };
    } catch (e) {
      return {
        saved: [],
        error: e.message || "Browser storage is unavailable.",
      };
    }
  };
  const initial = useRef(null);
  if (!initial.current) initial.current = load();
  const [saved, setSaved] = useState(initial.current.saved);
  const [error, setError] = useState(initial.current.error);
  const defaultEntry = initial.current.saved.find((x) => x.isDefault);
  const [selected, setSelected] = useState(defaultEntry?.name || "");
  const [value, setValue] = useState(() =>
    normalizeLayout(defaultEntry?.layout, cols, defaults),
  );
  const [custom, setCustom] = useState(!!defaultEntry);
  const previous = useRef(id);
  useEffect(() => {
    if (previous.current === id) return;
    previous.current = id;
    const data = load(),
      entry = data.saved.find((x) => x.isDefault);
    setSaved(data.saved);
    setError(data.error);
    setSelected(entry?.name || "");
    setValue(normalizeLayout(entry?.layout, cols, defaults));
    setCustom(!!entry);
  }, [id]);
  const standard = normalizeLayout(null, cols, defaults);
  const layout = normalizeLayout(custom ? value : null, cols, defaults);
  const baseline = selected
    ? normalizeLayout(
        saved.find((x) => x.name === selected)?.layout,
        cols,
        defaults,
      )
    : standard;
  const changed = JSON.stringify(layout) !== JSON.stringify(baseline);
  const apply = (next) => {
    setCustom(true);
    setValue(normalizeLayout(next, cols, defaults));
  };
  const choose = (name) => {
    setSelected(name);
    setCustom(!!name);
    setValue(
      normalizeLayout(
        saved.find((x) => x.name === name)?.layout,
        cols,
        defaults,
      ),
    );
  };
  const save = (entry) => {
    try {
      // Read immediately before writing so another open table/tab's saves are preserved.
      const next = saveLayout(
        window.localStorage,
        id,
        readLayouts(window.localStorage, id),
        {
          ...entry,
          layout: normalizeLayout(entry.layout || layout, cols, defaults),
        },
      );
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
      const next = readLayouts(window.localStorage, id).filter(
        (x) => x.name !== selected,
      );
      window.localStorage.setItem(storageKey(id), JSON.stringify(next));
      setSaved(next);
      choose("");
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

/* `inline`: the controls sit in the table's own toolbar row (Table's `compact`), not a bar of their own. */
export function LayoutToolbar({ control: c, grouping = true, units = true, inline = false }) {
  const [dialog, setDialog] = useState("");
  const [draft, setDraft] = useState(null);
  const close = () => {
    setDialog("");
    setDraft(null);
  };
  return (
    <>
      <div className={"table-layoutbar" + (inline ? " inline" : "")} aria-label="Table layout controls">
        <label>
          Layout{" "}
          <select
            aria-label="Saved layout"
            value={c.selected}
            onChange={(e) => c.choose(e.target.value)}
          >
            <option value="">Standard</option>
            {c.saved.map((x) => (
              <option key={x.name} value={x.name}>
                {x.name}
                {x.isDefault ? " (default)" : ""}
              </option>
            ))}
          </select>
        </label>
        {c.changed && <span className="layout-modified">Modified</span>}
        <button
          type="button"
          className="button secondary small"
          onClick={() => setDialog("change")}
        >
          <Columns3 size={13} />
          Change Layout
        </button>
        <button
          type="button"
          className="button secondary small"
          onClick={() => setDialog("save")}
        >
          <Save size={13} />
          Save Layout
        </button>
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
                  <select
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
                  </select>
                  <select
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
                  </select>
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
                  <select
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
                  </select>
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
                <select
                  aria-label="Amount unit"
                  value={draft.unit}
                  onChange={(e) => patch({ unit: e.target.value })}
                >
                  {UNITS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Row spacing
              <select
                aria-label="Row spacing"
                value={draft.density}
                onChange={(e) => patch({ density: e.target.value })}
              >
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable</option>
              </select>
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
