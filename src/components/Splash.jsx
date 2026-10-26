/* The full-screen loading state shown while the session is restored and the workspace
   is read from SAP: the logo inside a turning ring, the step being waited on, and an
   indeterminate bar. With `error`, the ring stops and `onRetry` offers another try.
   Styled by .splash in app.css, as the reference UI's page loading state. */
import React from "react";
import fsLogo from "../assets/fs-logo.png";
import { Button } from "./Button.jsx";
import { Loader } from "./Loader.jsx";

export function Splash({ title = "LAS Central", step, error, onRetry }) {
  return (
    <main className={"splash" + (error ? " failed" : "")} aria-busy={!error}>
      <div className="splash-card">
        <div className="splash-mark">
          <span className="splash-ring" aria-hidden="true" />
          <img src={fsLogo} alt="" />
        </div>
        <strong className="splash-title">{title}</strong>
        {error ? (
          <>
            <p className="splash-step error" role="alert">
              {error}
            </p>
            {onRetry && <Button onClick={onRetry}>Retry</Button>}
          </>
        ) : (
          <>
            <p className="splash-step">
              <Loader label={step} /> {step}
            </p>
            <span className="splash-bar" aria-hidden="true">
              <i />
            </span>
          </>
        )}
      </div>
    </main>
  );
}
