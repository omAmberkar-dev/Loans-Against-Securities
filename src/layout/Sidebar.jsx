/*
 * The sidebar: four sections, each a dropdown header with its pages under it, aligned with the
 * header. Open sections show their pages; a click pins a section open or closed. The folded rail shows the
 * same sections: pages for open ones, one icon for each closed one. Which pages a role sees is as it was.
 */
import React, { useState } from "react";
import { Briefcase, ChevronDown, LayoutDashboard, PanelLeftClose, PanelLeftOpen, ShieldCheck, SlidersHorizontal, Users } from "lucide-react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { DESC, NAV, SECTIONS } from "./navigation.js";

const RAIL_CHOICES = [
  ["auto", "Collapse on hover"],
  ["manual", "Keep open, fold with button"],
];
// One icon per section: shown in the folded rail for a closed section.
const SECTION_ICONS = {
  Dashboard: LayoutDashboard,
  "Customers & applications": Users,
  "Loans & servicing": Briefcase,
  "Admin & reporting": ShieldCheck,
};
const SECTION_CHOICES = [
  ["auto", "Open on hover"],
  ["open", "Always open"],
  ["closed", "Always closed"],
];

export function Sidebar({ prefs, setPrefs }) {
  const { can, checker, go, maker, page, setSidebarOpen, sidebarOpen } = useWorkspace();
  const [pinned, setPinned] = useState({}); // section label -> true (pinned open) / false (pinned closed)
  const [optionsOpen, setOptionsOpen] = useState(false);
  const visible = NAV.filter(([, , , need]) =>
    need === "checker" ? checker : need === "admin" ? checker && maker : need ? need.split("|").some(can) : true,
  );
  const byId = Object.fromEntries(visible.map((entry) => [entry[0], entry]));
  const sections = SECTIONS.map((s) => ({ label: s.label, items: s.pages.map((id) => byId[id]).filter(Boolean) })).filter(
    (s) => s.items.length,
  );
  // One rule for both the folded rail and the expanded sidebar, so they always show the same pages:
  // "Always open" opens every section, "Always closed" opens none, and "Open on hover" opens every section
  // unless the user has clicked it closed. A click pins a section open or closed.
  const isOpen = (label) => {
    if (prefs.sections === "open") return true;
    if (label in pinned) return pinned[label];
    return prefs.sections !== "closed";
  };
  return (
    <>
      {sidebarOpen && (
        <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />
      )}
      <aside id="workspace-navigation" className={"sidebar" + (sidebarOpen ? " open" : "")}>
        <nav aria-label="Workspace">
          {sections.map((s) => {
            const open = isOpen(s.label);
            const SectionIcon = SECTION_ICONS[s.label];
            return (
              <div key={s.label} className={"nav-section" + (open ? " open" : "")}>
                <button
                  type="button"
                  className="nav-section-head"
                  aria-expanded={open}
                  onClick={() => setPinned((p) => ({ ...p, [s.label]: !open }))}
                >
                  {SectionIcon && <SectionIcon size={18} aria-hidden="true" className="nav-icon nav-section-icon" />}
                  <span>{s.label}</span>
                  <ChevronDown size={14} aria-hidden="true" className="nav-chevron" />
                </button>
                <div className="nav-section-items">
                    {s.items.map(([id, label, Icon]) => (
                      <button
                        key={id}
                        data-tip={DESC[id]}
                        className={page === id ? "active" : ""}
                        aria-current={page === id ? "page" : undefined}
                        onClick={() => go(id)}
                      >
                        <i className="nav-icon">
                          <Icon size={16} aria-hidden="true" />
                        </i>
                        <span>{label}</span>
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="nav-options-bar">
          {prefs.rail === "manual" && (
            <button
              type="button"
              className="nav-options-btn"
              onClick={() => setPrefs({ folded: !prefs.folded })}
            >
              {prefs.folded ? <PanelLeftOpen size={14} aria-hidden="true" /> : <PanelLeftClose size={14} aria-hidden="true" />}
              <span>{prefs.folded ? "Expand" : "Fold"}</span>
            </button>
          )}
          <button
            type="button"
            className="nav-options-btn"
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((o) => !o)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Sidebar options</span>
          </button>
        </div>
        {optionsOpen && (
          <div className="nav-options nav-options-up">
            <fieldset>
              <legend>Sidebar</legend>
              {RAIL_CHOICES.map(([value, text]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="nav-rail"
                    value={value}
                    checked={prefs.rail === value}
                    onChange={() => setPrefs({ rail: value, folded: false })}
                  />
                  <span>{text}</span>
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>Sections</legend>
              {SECTION_CHOICES.map(([value, text]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="nav-sections"
                    value={value}
                    checked={prefs.sections === value}
                    onChange={() => setPrefs({ sections: value })}
                  />
                  <span>{text}</span>
                </label>
              ))}
            </fieldset>
          </div>
        )}
      </aside>
    </>
  );
}
