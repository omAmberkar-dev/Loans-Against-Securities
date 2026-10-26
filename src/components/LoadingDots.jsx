import React from "react";
/*
 * The loader inside a button or an icon slot: LAS's own four dots in the logo's colours
 * (red, yellow, green, grey), pulsing in turn — the same animation as Loader.jsx (.loader in
 * app.css), restored on 2026-10-26 in place of the reference UI's dots.
 *
 * `label`: what is loading, announced to assistive technology (role="status"). Leave it out
 * when the dots sit beside text that already says so ("Saving…"), so the button's own words
 * are what is read and its text is unchanged. `size` is accepted for the callers' sake; the
 * loader has one size.
 */
export function LoadingDots({ label, className = "" }) {
  return (
    <span
      className={["loader", className].filter(Boolean).join(" ")}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
    >
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
