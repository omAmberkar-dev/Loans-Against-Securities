import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
/*
 * The application's tooltips: any element with a `data-tip` attribute shows that text
 * in a small label when the pointer rests on it, or when it is reached with the
 * keyboard. One layer, mounted once, serves every screen, so a tooltip is added by
 * writing `data-tip="…"` on the element and nothing else. The innermost element with a
 * tip wins (a column header's tip over its table's).
 *
 * Above the element by default, below it when there is no room, never off screen.
 * While shown, the element is described by the tooltip (aria-describedby). Typing in a
 * text field does not raise one: the field's own placeholder and hint cover that.
 */
const DELAY = 400;
const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([readonly]),textarea';

export function TooltipLayer() {
  const [tip, setTip] = useState(null),
    timer = useRef(),
    target = useRef(),
    box = useRef(),
    // An element whose plain `title` is shown here instead of the browser's own tooltip, until the pointer leaves it.
    stashed = useRef(null);
  useEffect(() => {
    const restore = () => {
      const el = stashed.current;
      if (!el) return;
      const text = el.getAttribute("data-tip");
      if (text !== null) el.setAttribute("title", text);
      el.removeAttribute("data-tip");
      stashed.current = null;
    };
    const hide = () => {
      restore();
      clearTimeout(timer.current);
      target.current?.removeAttribute("aria-describedby");
      target.current = null;
      setTip(null);
    };
    const show = (el, wait) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const text = el.getAttribute("data-tip");
        if (!text || !el.isConnected) return;
        target.current = el;
        el.setAttribute("aria-describedby", "app-tooltip");
        setTip({ text, rect: el.getBoundingClientRect() });
      }, wait);
    };
    const over = (e) => {
      const el = e.target.closest?.("[data-tip],[title]");
      if (el === target.current) return;
      hide();
      if (!el) return;
      if (!el.hasAttribute("data-tip")) {
        el.setAttribute("data-tip", el.getAttribute("title"));
        el.removeAttribute("title");
        stashed.current = el;
      }
      show(el, DELAY);
    };
    const out = (e) => {
      const el = e.target.closest?.("[data-tip],[title]");
      if (el && !el.contains(e.relatedTarget)) hide();
    };
    const focus = (e) => {
      const el = e.target.closest?.("[data-tip]");
      // Keyboard focus only: a click already showed it, and typing needs no label.
      if (!el || e.target.matches(TYPING) || !e.target.matches(":focus-visible")) return;
      hide();
      show(el, 0);
    };
    const key = (e) => e.key === "Escape" && hide();
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);
  // Placed once its own size is known: centred on the element, kept on screen.
  const [place, setPlace] = useState(null);
  useEffect(() => {
    if (!tip || !box.current) return setPlace(null);
    const { width, height } = box.current.getBoundingClientRect(),
      r = tip.rect,
      gap = 8,
      above = r.top - height - gap >= 8;
    setPlace({
      left: Math.max(8, Math.min(window.innerWidth - width - 8, r.left + r.width / 2 - width / 2)),
      top: above ? r.top - height - gap : r.bottom + gap,
      side: above ? "above" : "below",
    });
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <div
      ref={box}
      id="app-tooltip"
      role="tooltip"
      className={"tooltip" + (place ? " " + place.side : "")}
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
