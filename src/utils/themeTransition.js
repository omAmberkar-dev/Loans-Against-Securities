/*
 * The day / night switch as a circle that opens from the toggle button and turns the whole screen to the
 * new theme (human, 2026-11-20: "while the theme change we get the coolest animation"). Uses the View
 * Transitions API where the browser has it; elsewhere, and for anyone who asks for reduced motion, the
 * theme simply changes.
 */
import { flushSync } from "react-dom";

const DURATION = 700;

export function switchTheme(next, setTheme, origin) {
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || reduce || !origin) {
    setTheme(next);
    return;
  }
  const { x, y } = origin;
  // The circle must reach the farthest corner of the window.
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const transition = document.startViewTransition(() => {
    // flushSync: the new theme is painted inside the transition, so the snapshot it animates is the new one.
    flushSync(() => setTheme(next));
  });
  transition.ready
    .then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: DURATION, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    })
    .catch(() => {});
}
