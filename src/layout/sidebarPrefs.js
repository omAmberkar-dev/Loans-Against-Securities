/*
 * The sidebar's options, chosen by the user and kept in this browser only (human, 2026-12-11).
 * rail: "auto" folds the sidebar to icons and opens it on hover; "manual" keeps it open until the
 *       user folds it with the options button.
 * folded: whether a manual sidebar is folded to icons.
 * sections: "auto" opens a section on hover or when its page is open; "open" keeps every section
 *       open; "closed" keeps sections closed until their header is clicked.
 */
import { useEffect, useState } from "react";

const KEY = "las.sidebar.prefs";
export const SIDEBAR_DEFAULTS = { rail: "auto", folded: false, sections: "auto" };

function read() {
  try {
    return { ...SIDEBAR_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return SIDEBAR_DEFAULTS;
  }
}

export function useSidebarPrefs() {
  const [prefs, setPrefs] = useState(read);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(prefs));
    } catch {
      // Private browsing or a full store: the options then last only for this visit.
    }
  }, [prefs]);
  return [prefs, (patch) => setPrefs((p) => ({ ...p, ...patch }))];
}
