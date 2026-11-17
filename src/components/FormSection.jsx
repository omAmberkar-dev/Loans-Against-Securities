import React from "react";
import { titleCase } from "../utils/format.js";
/*
 * A titled group of fields across the whole width of a form grid. It is the heading
 * only — the fields that follow it in the grid belong to it — so the form stays one
 * grid and its fields reflow from three columns to one on a narrow screen.
 */
export function FormSection({ title }) {
  return <h3 className="section-label form-section">{titleCase(title)}</h3>;
}
