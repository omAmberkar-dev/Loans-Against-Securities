import React, { useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { getSapConnection } from "../api/endpoints.js";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { lastSapAnswer } from "../sap/activity.js";
/*
 * "VPN is down" (human, 2026-10-28): SAP sits behind the FortiVPN, and every screen reads SAP,
 * so a dropped VPN is said at once, on top of every page and dialog, instead of each screen
 * failing on its own. The server checks it can open a connection to SAP
 * (GET /api/sap/connection) every CHECK_MS while the tab is visible; the bar stays until SAP
 * answers again, and then says so briefly. In relay mode (human, 2026-11-12) the server never
 * reaches SAP: this tab checks through the SAP local relay itself (src/sap/relayHealth.js), and
 * the bar says whether the relay is not running or the VPN is down.
 */
/* Every 30 s: in relay mode each check is a SAP logon of the technical user (the relay accepts
   only requests with the login, human 2026-11-13), so not more often than that. */
const CHECK_MS = 30000;

export function VpnStatus() {
  const { setNotice } = useWorkspace();
  const [down, setDown] = useState(null); // null: fine; otherwise { cause, reason }
  const wasDown = useRef(false);
  useEffect(() => {
    let alive = true;
    // The server asks: straight, or in relay mode through this tab and its relay, with the login.
    const ask = () => getSapConnection();
    const check = () => {
      if (document.visibilityState === "hidden") return;
      /* SAP answered one of this tab's own calls within the interval: it is reachable, and asking
         again would only be one more SAP call (human, 2026-11-14). Once it is down, every check asks. */
      if (!wasDown.current && Date.now() - lastSapAnswer() < CHECK_MS) return setDown(null);
      ask().then(
        (r) => {
          if (!alive || r.configured === false) return;
          if (r.reachable) {
            if (wasDown.current) setNotice("SAP is reachable again.");
            wasDown.current = false;
            setDown(null);
          } else {
            wasDown.current = true;
            setDown({ cause: r.cause || "vpn", reason: r.reason || "" });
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
      <b>{down.cause === "relay" ? "SAP local relay is not running" : "VPN is down"}</b>
      <span>
        {down.cause === "relay"
          ? `${down.reason} Nothing can be read from or saved to SAP until it is.`
          : "SAP cannot be reached, so nothing can be read or saved. Connect FortiVPN; the screens refresh once it is back."}
      </span>
    </div>
  );
}
