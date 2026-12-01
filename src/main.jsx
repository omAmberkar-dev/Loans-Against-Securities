/*
 * Frontend entry point (index.html loads this).
 *
 *   App.jsx     session, workspace state and page routing
 *   api/        every HTTP call to the server
 *   context/    the workspace shared with pages, modals and forms
 *   layout/     the signed-in frame and navigation
 *   pages/      one component per screen
 *   modals/     the modal slot and each record's detail view
 *   forms/      workflow form definitions and the document upload form
 *   tables/     table rows and column definitions
 *   state/      values derived from the workspace snapshot
 *   components/ reusable UI primitives
 *   utils/      formatting and download helpers
 */
import React from "react";
import { createRoot } from "react-dom/client";
// import "@fontsource-variable/inter";
// The app font: Space Grotesk, forced everywhere (human, 2026-11-24; Host Grotesk before it, IBM Plex Sans before that).
// below, comment this one, and swap the --font-sans lines in styles/tokens.css.
import "@fontsource-variable/space-grotesk";
// import "@fontsource-variable/ibm-plex-sans";
// The design system (the reference UI): tokens first (every colour, radius and space),
// then the layers; then the LAS-only screens' sheets, which read the same tokens.
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/layout.css";
import "./styles/pages.css";
import "./styles/motion.css";
import "./styles/login.css";
import "./styles/app.css";
import "./styles/reports.css";
import "./styles/vendorRequest.css";
import "./styles/customerQueue.css";
import "./styles/reportingTheme.css";
import { App } from "./App.jsx";
import { TooltipLayer } from "./components/Tooltip.jsx";
// Last: the application-wide uniform layer (field widths, dialog sizes, buttons, errors,
// total rows), after the screens' own sheets that App.jsx pulls in above.
import "./styles/uniform.css";
// After it: the record pop-ups' flat summary-strip-and-sections look (styles/modalDetails.css).
import "./styles/modalDetails.css";
// Then the same shell for every other pop-up: forms, remarks, confirmations, report dialogs (styles/modalLayout.css).
import "./styles/modalLayout.css";
// Last of all: the night (dark theme) fixes for the few fixed light colours left on screens (styles/night.css).
import "./styles/night.css";
// Record pop-up group titles with an icon chip (option 4). To go back to the plain bold title with a
// rule under it (option 1), delete this line.
document.documentElement.dataset.detailHeader = "chip";

createRoot(document.getElementById("root")).render(
  <>
    <App />
    <TooltipLayer />
  </>,
);
