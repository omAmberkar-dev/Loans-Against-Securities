import React from "react";
import { LoadingDots } from "./LoadingDots.jsx";
/*
 * The button hierarchy:
 *   primary (default)   blue fill, white type: the one main action on a screen
 *   secondary           blue outline, black / white type: cancel, back, view
 *   danger              red fill, white type: delete, reject, reset
 *   secondary + danger  red outline: a destructive choice that is not the main action
 *   warning             amber fill, black type: push back / reverse, sending a record back
 * `small`: the compact toolbar size. `loading`: shows the four dots and disables the
 * button; the label stays as given ("Saving…").
 * `tip`: the button's tooltip (components/Tooltip.jsx).
 */
export function Button({
  children,
  secondary = false,
  danger = false,
  warning = false,
  small = false,
  loading = false,
  tip,
  className,
  disabled,
  ...p
}) {
  return (
    <button
      className={["button", secondary && "secondary", danger && "danger", warning && "warning", small && "small", className]
        .filter(Boolean)
        .join(" ")}
      data-tip={tip}
      disabled={disabled || loading}
      {...p}
    >
      {loading && <LoadingDots size="sm" />}
      {children}
    </button>
  );
}
