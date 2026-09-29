/*
 * The signed-in workspace, shared with every page, modal and form.
 *
 * App builds the value once per render: the server snapshot (`data`), the user and
 * their role flags, the navigation and modal state, the actions that call the API
 * (`act`, `run`, `reload`), and the derived lookups, rows, columns and form openers
 * from state/, tables/ and forms/.
 */
import { createContext, useContext } from "react";

export const WorkspaceContext = createContext(null);

export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace)
    throw new Error("useWorkspace must be used inside the signed-in App.");
  return workspace;
}
