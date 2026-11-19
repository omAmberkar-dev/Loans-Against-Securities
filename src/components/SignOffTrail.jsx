/*
 * The memo's sign-off as the app shows it above the PDF (human, 2026-11-19: the sign-off block "familiar with the
 * other application UI", modern, with smooth animation): Prepared, Reviewed and Approved By as three steps on a
 * track. A step LAS has filled (a name or a date) is done: a green tick pops into its dot and the track fills to it;
 * a step still to sign by hand has a softly pulsing ring. The cards rise in one after another. Motion is off for
 * anyone who asks for reduced motion (styles/motion.css).
 *   <SignOffTrail signOff={memo.signOff} />   (signOffSteps in modals/details/sanctionMemo.js)
 */
import React from "react";
import { Check, PenLine } from "lucide-react";
import { signOffSteps } from "../modals/details/sanctionMemo.js";

export function SignOffTrail({ signOff }) {
  const steps = signOffSteps(signOff);
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="signoff" aria-label="Sign-off">
      <header className="signoff-head">
        <h3>Sign-off</h3>
        <span className="signoff-count">
          {done} of {steps.length} signed
        </span>
        <span className="signoff-meter" aria-hidden="true">
          <i style={{ "--to": `${(done / steps.length) * 100}%` }} />
        </span>
      </header>
      <ol className="signoff-trail">
        {steps.map((s, i) => (
          <li key={s.key} className={"signoff-step " + (s.done ? "done" : "open")} style={{ "--i": i }}>
            <span className="signoff-dot" aria-hidden="true">
              {s.done ? <Check size={14} strokeWidth={3} /> : <span>{i + 1}</span>}
            </span>
            <div className="signoff-card">
              <div className="signoff-card-top">
                <b>{s.title}</b>
                <span className={"signoff-pill " + (s.done ? "done" : "open")}>
                  {s.done ? <Check size={11} strokeWidth={3} aria-hidden="true" /> : <PenLine size={11} aria-hidden="true" />}
                  {s.done ? "Done" : "To sign"}
                </span>
              </div>
              <dl>
                <div>
                  <dt>Name</dt>
                  <dd>{s.name || "—"}</dd>
                </div>
                <div>
                  <dt>Date</dt>
                  <dd>{s.date || "—"}</dd>
                </div>
              </dl>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
