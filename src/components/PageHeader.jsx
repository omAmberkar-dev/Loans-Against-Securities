import React from "react";
import { ChevronRight } from "lucide-react";
/* Where the page sits: "Workspace › Applications & sanctions". The last crumb is the page. */
export function Breadcrumb({ items }) {
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <ol>
        {items.map((item, i) => (
          <li key={item}>
            {i === items.length - 1 ? (
              <span aria-current="page">{item}</span>
            ) : (
              <>
                <span>{item}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/*
 * The top of every page, as its own surface: the page's icon in a blue tile,
 * breadcrumb, title, one line on what the page is for, then its actions.
 * `band`: the blue header band (white type) with an optional illustration — for the
 * overview's welcome, not for every page.
 */
export function PageHeader({ breadcrumb, title, titleAction, description, actions, icon: Icon, band = false, illustration }) {
  return (
    <header className={"page-heading" + (band ? " band" : "")}>
      <div className="surface-arches" aria-hidden="true" />
      {Icon && (
        <span className="page-icon" aria-hidden="true">
          <Icon size={22} />
        </span>
      )}
      <div className="page-heading-text">
        {breadcrumb && <Breadcrumb items={breadcrumb} />}
        {/* A titleAction makes the title the way back (a report's title goes back to the reports list). */}
        <h1
          className={"page-title" + (titleAction ? " page-title-link" : "")}
          onClick={titleAction}
          onKeyDown={
            titleAction
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    titleAction();
                  }
                }
              : undefined
          }
          role={titleAction ? "button" : undefined}
          tabIndex={titleAction ? 0 : undefined}
          title={titleAction ? "Back to the list" : undefined}
        >
          {title}
        </h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="heading-actions">{actions}</div>}
      {illustration && <div className="page-illustration">{illustration}</div>}
    </header>
  );
}
