import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
/*
 * A compact pick list for the long SAP lists (product
 * types, business partners) where a native select opens a screen-high list, often
 * upwards. The list is drawn in document.body (a portal) under the field with
 * position: fixed, so a dialog's scroll area never clips it and the <label> a Field
 * wraps round the button does not re-click it when an option is picked. Its height is
 * capped to the available space; near the bottom it opens above the field. Every
 * list opens with a search box, which matches an option's label or its code. With
 * display(value), the closed field shows a short form of the choice. Keyboard: ↓/↑
 * move, Enter picks, Esc closes (the dialog stays).
 */
export function Combo({
  options,
  value,
  onChange,
  placeholder = "Select…",
  disabled,
  busy,
  invalid,
  label,
  display,
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [active, setActive] = useState(0),
    [place, setPlace] = useState(null);
  const root = useRef(),
    trigger = useRef(),
    panel = useRef(),
    list = useRef(),
    search = useRef();
  const selected = options.find((o) => String(o.value) === String(value));

  const q = query.trim().toLowerCase();
  const shown = q
    ? options.filter((o) =>
        // `search`: words an option is found by without showing them (a security's ISIN).
        [o.label, o.value, o.search].some((v) => v != null && String(v).toLowerCase().includes(q)),
      )
    : options;

  /* Under the field, as wide as it (at least the panel's 220px), never taller than the room
     below it, and kept inside the dialog it opens in (or the window): a field near the
     dialog's right edge opens its list leftwards rather than past the edge (human, 2026-10-29). */
  const measure = () => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop || 0;
    const viewportBottom = viewportTop + (viewport?.height || window.innerHeight);
    const below = Math.max(0, viewportBottom - r.bottom - 12);
    const above = Math.max(0, r.top - viewportTop - 12);
    const upwards = below < 160 && above > below;
    const room = Math.min(300, upwards ? above : below);
    const box = trigger.current.closest(".modal")?.getBoundingClientRect() || { left: 0, right: window.innerWidth };
    const edge = 8,
      inner = Math.max(0, box.right - box.left - 2 * edge),
      width = Math.min(Math.max(r.width, 220), inner || r.width),
      left = Math.max(box.left + edge, Math.min(r.left, box.right - edge - width));
    setPlace({
      left,
      ...(upwards ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      width,
      maxHeight: room,
    });
  };
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const onScroll = (e) => {
      // Scrolling the list itself is fine; scrolling the page or dialog moves the field.
      if (!panel.current?.contains(e.target)) measure();
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, true);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll, true);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return setQuery("");
    setActive(
      Math.max(
        0,
        options.findIndex((o) => String(o.value) === String(value)),
      ),
    );
    setTimeout(() => search.current?.focus(), 0);
    const outside = (e) =>
      !root.current?.contains(e.target) &&
      !panel.current?.contains(e.target) &&
      setOpen(false);
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  const choose = (o) => {
    onChange(o.value);
    setOpen(false);
    trigger.current?.focus();
  };
  function keys(e) {
    if (e.key === "ArrowDown")
      setActive((i) => Math.min(shown.length - 1, i + 1));
    else if (e.key === "ArrowUp") setActive((i) => Math.max(0, i - 1));
    else if (e.key === "Enter" && shown[active]) choose(shown[active]);
    else if (e.key === "Escape") {
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
      trigger.current?.focus();
      return;
    } else return;
    // Esc and Enter belong to the list here, not to the dialog or the form around it.
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <div className={"combo" + (open ? " open" : "")} ref={root}>
      <button
        type="button"
        ref={trigger}
        className="combo-trigger"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-busy={busy || undefined}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (!open && ["ArrowDown", "Enter", " "].includes(e.key)) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className={selected ? "combo-value" : "combo-placeholder"}>
          {selected ? (display ? display(selected.value) : selected.label) : placeholder}
        </span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            className="combo-panel"
            ref={panel}
            style={place || undefined}
            onKeyDown={keys}
          >
            <div className="combo-search">
              <Search size={14} aria-hidden="true" />
              <input
                ref={search}
                aria-label={"Search " + (label || "options")}
                placeholder="Type to search…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <ul
              className="combo-list"
              role="listbox"
              ref={list}
              tabIndex={-1}
              aria-label={label}
            >
              {shown.length ? (
                shown.map((o, i) => {
                  const on = String(o.value) === String(value);
                  return (
                    <li
                      key={o.value}
                      role="option"
                      data-index={i}
                      data-value={o.value}
                      aria-selected={on}
                      className={
                        (i === active ? "active" : "") + (on ? " selected" : "")
                      }
                      onMouseEnter={() => setActive(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(o)}
                    >
                      <span>{o.label}</span>
                      {on && <Check size={14} aria-hidden="true" />}
                    </li>
                  );
                })
              ) : (
                <li className="combo-empty">No match for “{query}”.</li>
              )}
            </ul>
          </div>,
          document.body,
        )}
    </div>
  );
}

/* The text of an option's children (a label built from several parts too). */
function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (React.isValidElement(node)) return textOf(node.props.children);
  return "";
}
/* The <option> children of a native select, as Combo's options (in order, groups included). */
function optionsOf(children) {
  const out = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === "option") {
      const label = textOf(child.props.children);
      out.push({ value: String(child.props.value ?? label), label });
    } else if (child.props.children) out.push(...optionsOf(child.props.children));
  });
  return out;
}
/*
 * A native select's drop-in: the same props (value, onChange(e) with e.target.value, disabled, aria-label, aria-invalid) and the same
 * <option> children, shown as a Combo with a search box. For the selects that have no searchable list of their own.
 */
export function SearchSelect({ children, value, onChange, disabled, "aria-label": ariaLabel, "aria-invalid": invalid, placeholder }) {
  return (
    <Combo
      label={ariaLabel}
      options={optionsOf(children)}
      value={value ?? ""}
      onChange={(v) => onChange?.({ target: { value: v } })}
      disabled={disabled}
      invalid={invalid}
      placeholder={placeholder}
    />
  );
}
