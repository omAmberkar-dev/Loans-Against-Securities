/* The full-screen loading state shown while the session is restored and the workspace
   is read from SAP: the logo's four colours as dots that stretch into bars and back, and the step being
   waited on. With `error`, the dots stop and `onRetry` offers another try.
   Styled by .splash in app.css, as the reference UI's page loading state. */
import React from "react";
import { Button } from "./Button.jsx";

export function Splash({ title = "LAS Central", step, error, onRetry }) {
  return (
    <main className={"splash" + (error ? " failed" : "")} aria-busy={!error}>
      <div className="splash-card">
        <div className="splash-mark" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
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
            <p className="splash-step">{step}</p>
          </>
        )}
      </div>
    </main>
  );
}
