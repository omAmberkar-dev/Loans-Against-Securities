import React from "react";
import { Button } from "./Button.jsx";
import { EmptyState } from "./EmptyState.jsx";
/*
 * A screen that fails while drawing shows what happened in its own place, under the page
 * header, instead of React unmounting the whole application (a blank window, as the
 * Collections maker screen did on 2026-10-26). The navigation stays usable; "Try again"
 * draws the screen again. Keyed by the page in App.jsx, so moving to another page starts
 * clean. The error itself goes to the browser console, never on screen.
 */
export class PageErrorBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error, info) {
    console.error(`The ${this.props.name || "page"} screen failed to draw:`, error, info?.componentStack);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="panel card" role="alert">
        <EmptyState
          illustration="error"
          title={`The ${this.props.name || "page"} screen could not be displayed`}
          action={<Button onClick={() => this.setState({ failed: false })}>Try again</Button>}
        >
          Something on this screen failed while it was being drawn, so nothing on it was shown. Your data is unchanged.
          Try again, or open another page from the menu; if it keeps happening, report it with the time it occurred.
        </EmptyState>
      </section>
    );
  }
}
