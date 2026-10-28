import React, { useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { getSapConnection } from "../api/endpoints.js";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
/*
 * "VPN is down" (human, 2026-10-28): SAP sits behind the FortiVPN, and every screen reads SAP,
 * so a dropped VPN is said at once, on top of every page and dialog, instead of each screen
 * failing on its own. The server checks it can open a connection to SAP
 * (GET /api/sap/connection) every CHECK_MS while the tab is visible; the bar stays until SAP
 * answers again, and then says so briefly.
 */
const CHECK_MS = 10000;

export function VpnStatus() {
  const { setNotice } = useWorkspace();
  const [down, setDown] = useState(null); // null: fine; otherwise the server's reason
  const wasDown = useRef(false);
  useEffect(() => {
    let alive = true;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      getSapConnection().then(
        (r) => {
          if (!alive || r.configured === false) return;
          if (r.reachable) {
            if (wasDown.current) setNotice("VPN is back: SAP is reachable again.");
            wasDown.current = false;
            setDown(null);
          } else {
            wasDown.current = true;
            setDown(r.reason || "");
          }
        },
        () => {}, // the LAS server itself not answering is not the VPN
      );
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  if (down === null) return null;
  return (
    <div className="vpn-down" role="alert">
      <WifiOff size={16} aria-hidden="true" />
      <b>VPN is down</b>
      <span>SAP cannot be reached, so nothing can be read or saved. Connect FortiVPN; the screens refresh once it is back.</span>
    </div>
  );
}
