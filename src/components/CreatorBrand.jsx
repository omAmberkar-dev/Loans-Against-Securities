/*
 * The Fourth Signal mark, as a link to the maker's site: pinned to the foot of the sidebar and
 * to the corner of the sign-in panel. Same implementation as the DSA app (creator-brand.jsx),
 * so both products carry the mark the same way. The SVG's colours are fixed and read on both themes.
 */
import React from "react";
import logo from "../assets/fourth-signal-logo.svg";
import "../styles/creatorBrand.css";

const CREATOR = {
  name: "Fourth Signal",
  url: "https://www.fourthsignal.com/",
  tooltip: "A Product of Fourth Signal India Pvt. Ltd."
};

export function CreatorBrand({ className = "" }) {
  return (
    <p className={["creator-brand", className].filter(Boolean).join(" ")}>
      <a
        className="creator-brand__link"
        href={CREATOR.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${CREATOR.name} (opens ${CREATOR.url})`}
        title={CREATOR.tooltip}
      >
        <img src={logo} alt="" className="creator-brand__logo" />
      </a>
    </p>
  );
}
