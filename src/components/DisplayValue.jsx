import React from "react";
import { displayIdentifier } from "../utils/display.js";

/* Format text children while keeping component props, event handlers and form values raw. */
export function displayValue(value) {
  if (typeof value === "string") return displayIdentifier(value);
  if (Array.isArray(value)) return value.map(displayValue);
  if (!React.isValidElement(value)) return value;
  if (typeof value.type !== "string" && value.type !== React.Fragment)
    return value;
  if (["input", "select", "textarea", "option", "svg"].includes(value.type))
    return value;
  return value.props.children === undefined
    ? value
    : React.cloneElement(
        value,
        {},
        React.Children.map(value.props.children, displayValue),
      );
}
export const DisplayValue = ({ children }) => displayValue(children);
