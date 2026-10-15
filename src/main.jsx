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
import "@fontsource-variable/inter";
import "./styles/styles.css";
import "./styles/login.css";
import "./styles/shell.css";
import "./styles/reports.css";
// Day theme colours (70% white, 30% blue), after the base sheets.
import "./styles/theme.css";
import "./styles/vendorRequest.css";
import "./styles/customerQueue.css";
import { App } from "./App.jsx";
import { TooltipLayer } from "./components/Tooltip.jsx";

createRoot(document.getElementById("root")).render(
  <>
    <App />
    <TooltipLayer />
  </>,
);
