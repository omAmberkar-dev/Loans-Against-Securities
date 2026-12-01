import React, { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Illustration } from "./Illustration.jsx";
import { X } from "lucide-react";
import { titleCase } from "../utils/format.js";
/* Open dialogs, innermost last. A dialog opened over another (an error over the
   application under review) is the only one that answers Esc and keeps Tab. */
const open = [];
let bodyOverflow = "";
/* The dialog widths a Modal takes by name (wide="…"). */
const KINDS = ["full", "review", "preview", "form", "narrow", "compact", "deal", "memo"];
/* Every banded dialog's heading carries a picture, as the application and sanction pop-ups' do
   (human, 2026-11-30): the one a caller names, else the one its title suggests. */
const ART_BY_TITLE = [
  [/customer|partner|onboard|vendor|key individual|missing/i, "customers"],
  [/collateral|security|securities|pledg|sale|sell/i, "collateral"],
  [/drawdown/i, "drawdown"],
  [/receipt|payment|prepayment|refund|invoice|allocat|journal|fi document|margin/i, "wallet"],
  [/report|limit|dpd|ageing|analytic|column|layout|filter/i, "analytics"],
  [/facility|deal|bank|loan|closure/i, "bank"],
];
const artFor = (title) => ART_BY_TITLE.find(([re]) => re.test(title || ""))?.[1] || "approval";
/*
 * Every dialog is drawn at the end of <body> (a portal), not where it is declared. A dialog
 * opened from inside another one (the Sanction / Drawdown Memo from an application's footer)
 * was otherwise nested in that footer, whose sticky stacking context put the outer dialog's
 * header and its close button over the inner dialog: two close buttons, the outer one
 * closing the wrong dialog. React events still bubble through the component tree.
 */
/* `band`: the blue header band (white type), for the workflow dialogs — an application,
   a customer, a form. The small outcome and confirmation dialogs pass band={false}. */
export function Modal({ title, subtitle, onClose, children, wide = false, band = true, art, className = "" }) {
  if (band && !art) art = artFor(title);
  const ref = useRef();
  const opener = useRef(document.activeElement);
  const close = useRef(onClose);
  close.current = onClose;
  const titleId = useId();
  useEffect(() => {
    const old = opener.current;
    if (!open.length) bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    open.push(ref);
    const timer = setTimeout(
      () => {
        if (!ref.current?.contains(document.activeElement))
          ref.current?.querySelector("button")?.focus({ preventScroll: true });
      },
      0,
    );
    function key(e) {
      if (open.at(-1) !== ref) return;
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        close.current();
      }
      if (e.key === "Tab") {
        const nodes = [
          ...ref.current.querySelectorAll(
            "button,input,select,textarea,a[href],[tabindex]",
          ),
        ].filter((x) =>
          !x.disabled &&
          x.tabIndex >= 0 &&
          !x.closest("[hidden], [inert]") &&
          getComputedStyle(x).display !== "none" &&
          getComputedStyle(x).visibility !== "hidden",
        );
        const first = nodes[0],
          last = nodes.at(-1);
        if (!first) {
          e.preventDefault();
          ref.current.focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(timer);
      const index = open.indexOf(ref);
      if (index !== -1) open.splice(index, 1);
      if (!open.length) document.body.style.overflow = bodyOverflow;
      document.removeEventListener("keydown", key);
      if (old?.isConnected && (!open.length || open.at(-1).current?.contains(old)))
        old.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        // wide: true for a detail view; "review" a little narrower (the application under
        // review); "preview" a record's preview at the shared preview width and "form" a
        // data-entry form at the sanction form's width (human, 2026-10-29); "full" for a form
        // whose table needs every inch. Sized to their content (human, 2026-11-03; styles/uniform.css):
        // "narrow" a reason or remark, "compact" a short form or a partner, "deal" SAP's deal and
        // facility displays, "memo" a PDF memo.
        className={["modal", wide && "wide", KINDS.includes(wide) && wide, className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className={"modal-head" + (band ? " band" : "") + (art ? " has-art" : "")}>
          {/* `art`: a small picture beside the heading (human, 2026-10-29), decorative. */}
          {art && <Illustration name={art} size={56} className="modal-art" />}
          <div className="modal-titles">
            <h2 id={titleId}>{titleCase(title)}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            className="icon-button"
            aria-label="Close dialog"
            data-tip="Close (Esc)"
            onClick={onClose}
          >
            <X size={21} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
