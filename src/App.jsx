/*
 * The application root: restores the session, loads the workspace snapshot, owns the
 * navigation / modal / notice state, and runs every command through the API. Signed
 * in, it hands all of that to the pages through WorkspaceContext.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  getCurrentUser,
  getWorkspace,
  prefetchLookups,
  runCommand,
  signOut as endSession,
} from "./api/endpoints.js";
import { ACCESS_CHANGED_EVENT, SESSION_ENDED_EVENT, keepSessionToken } from "./api/client.js";

/* No activity for this long ends the session (the server ends it on the same limit: workspace/sessions.mjs). */
const IDLE_MS = 30 * 60000;
const ENDED_NOTE = "Your session has ended. Sign in again to continue.";
const IDLE_NOTE = "You were signed out after 30 minutes without activity. Sign in again to continue.";
import { Splash } from "./components/Splash.jsx";
import { MissingDetailsDialog } from "./pages/customers/MissingDetailsDialog.jsx";
import { MISSING_CODE } from "../server/services/customer-readiness-rules.mjs";
import { AppSkeleton } from "./components/AppSkeleton.jsx";
import { Tabs } from "./components/Tabs.jsx";
import { WorkspaceContext } from "./context/WorkspaceContext.jsx";
import { workflowForms } from "./forms/workflowForms.js";
import { AppShell } from "./layout/AppShell.jsx";
import { AccountingPage } from "./pages/AccountingPage.jsx";
import { AllocationsPage } from "./pages/AllocationsPage.jsx";
import { ApplicationsPage } from "./pages/ApplicationsPage.jsx";
import { CollateralMasterPage } from "./pages/CollateralMasterPage.jsx";
import { CollateralPledgingPage } from "./pages/CollateralPledgingPage.jsx";
import { CollectionsPage } from "./pages/CollectionsPage.jsx";
import { CustomersPage } from "./pages/CustomersPage.jsx";
import { InvoicingPage } from "./pages/InvoicingPage.jsx";
import { LoansPage } from "./pages/LoansPage.jsx";
import { LimitMonitoringPage } from "./pages/LimitMonitoringPage.jsx";
import { LoginPage } from "./pages/LoginPage.jsx";
import { MasterDataPage } from "./pages/MasterDataPage.jsx";
import { OverviewPage } from "./pages/OverviewPage.jsx";
import { LifecyclePage } from "./pages/LifecyclePage.jsx";
import { RefundPage } from "./pages/RefundPage.jsx";
import { ClosurePage } from "./pages/ClosurePage.jsx";
import { SalePage } from "./pages/SalePage.jsx";
import { PrepaymentPage } from "./pages/PrepaymentPage.jsx";
import { PrepaymentApprovalPage } from "./pages/PrepaymentApprovalPage.jsx";
import { PaymentMonitorPage } from "./pages/PaymentMonitorPage.jsx";
import { ReportsPage } from "./pages/ReportsPage.jsx";
import { SettingsPage } from "./pages/SettingsPage.jsx";
import { IntegrationsPage } from "./pages/IntegrationsPage.jsx";
import { SapConfigPage } from "./pages/SapConfigPage.jsx";
import { AccessAdminPage } from "./pages/AccessAdminPage.jsx";
import { ProfilePage } from "./pages/ProfilePage.jsx";
import { workspaceModel } from "./state/workspaceModel.js";
import { tableColumns } from "./tables/columns.jsx";
import { tableRows } from "./tables/rows.js";
import { PageErrorBoundary } from "./components/PageErrorBoundary.jsx";
import { NAV } from "./layout/navigation.js";
import { successMessage } from "./utils/messages.js";

/* How often the workspace is read from SAP again in the background (human, 2026-10-27). Every
   minute (human, 2026-11-14: "many API calls repeatedly ... remove the redundant ones"): each read
   is some 15 SAP services; a save still reloads at once. */
const POLL_MS = 60000;
const sameGrants = (a, b) => JSON.stringify([...(a?.grants || [])].sort()) === JSON.stringify([...(b?.grants || [])].sort());

/* Route id (the URL hash, and NAV in layout/navigation.js) → page component. */
const PAGES = {
  overview: OverviewPage,
  lifecycle: LifecyclePage,
  customers: CustomersPage,
  collateralmaster: CollateralMasterPage,
  proposals: ApplicationsPage,
  pledging: CollateralPledgingPage,
  loans: LoansPage,
  limits: LimitMonitoringPage,
  collections: CollectionsPage,
  allocations: AllocationsPage,
  prepayment: PrepaymentPage,
  prepaymentapproval: PrepaymentApprovalPage,
  paymentmonitor: PaymentMonitorPage,
  refund: RefundPage,
  closure: ClosurePage,
  sale: SalePage,
  invoicing: InvoicingPage,
  masterdata: MasterDataPage,
  accounting: AccountingPage,
  reports: ReportsPage,
  lendingpolicy: SettingsPage,
  integrations: IntegrationsPage,
  sapconfig: SapConfigPage,
  access: AccessAdminPage,
  profile: ProfilePage,
};
/* The URL hash: "page", or "page/tab" for one screen of a page, so that screen can be linked
   to and the browser's Back returns from it (Reports & audit's reports: #reports/dpd opens
   the DPD / Ageing Report, #reports its tiles). A hash with no "/" is a page, as before. */
const routeOf = (hash) => {
  const [page, tab = ""] = hash.split("/");
  // The Collateral shortfall monitoring page was removed (human, 2026-11-04): an old #risk link
  // opens the Limit Monitoring Report, which reads the same daily valuation run.
  if (page === "risk") return { page: "limits", tab: "" };
  // "Settings & integrations" was split in three (human, 2026-12-10): an old #settings link opens the Lending policy.
  if (page === "settings") return { page: "lendingpolicy", tab: "" };
  // Limit monitoring is its own page now (human, 2026-11-04); its Reports & audit link opens it.
  if (page === "reports" && tab === "limit-monitoring") return { page: "limits", tab: "" };
  return { page: page || "overview", tab };
};
const route = () => routeOf(location.hash.slice(1));

/* How often a signed-in tab asks the server to run the SAP jobs that are due. */

export function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [user, setUser] = useState(null),
    [endNote, setEndNote] = useState(""),
    [checking, setChecking] = useState(true),
    [data, setData] = useState(null),
    [page, setPage] = useState(() => route().page),
    [modal, setModal] = useState(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [missing, setMissing] = useState(null), // { kind, partner, missing } from a refusal for the customer's missing details
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState(() => route().tab),
    [theme, setTheme] = useState(
      () => localStorage.getItem("las-theme") || "light",
    );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("las-theme", theme);
  }, [theme]);
  useEffect(() => {
    getCurrentUser()
      .then((r) => setUser(r.user))
      .catch(() => {})
      .finally(() => setChecking(false));
    const hash = () => {
      const r = route();
      setPage(r.page);
      setTab(r.tab);
    };
    window.addEventListener("hashchange", hash);
    /* The session cookie is shared by every tab of this browser, so signing in as another role in
       one tab changes who the others act as. When this tab regains focus it re-reads who is
       signed in, so what it shows (the Customer button, the checker's queue) matches the
       server's answer instead of failing on the first click. */
    const resync = () =>
      document.visibilityState !== "hidden" &&
      getCurrentUser()
        .then((r) => setUser((u) => (u && (u.username !== r.user.username || !sameGrants(u, r.user)) ? r.user : u)))
        .catch(() => {});
    /* An admin changed this user's roles while the page is open: the server ran a call with the new access and
       said so (src/api/client.js), so who the user is now is read again, and the pages, tabs and buttons follow. */
    const accessChanged = () =>
      getCurrentUser()
        .then((r) => setUser((u) => (u && !sameGrants(u, r.user) ? r.user : u)))
        .catch(() => {});
    window.addEventListener(ACCESS_CHANGED_EVENT, accessChanged);
    /* The server refused a signed-in call: the session has ended, so the sign-in page comes back. */
    const ended = () => {
      setEndNote(ENDED_NOTE);
      setUser(null);
      setData(null);
    };
    window.addEventListener(SESSION_ENDED_EVENT, ended);
    window.addEventListener("focus", resync);
    document.addEventListener("visibilitychange", resync);
    return () => {
      window.removeEventListener("hashchange", hash);
      window.removeEventListener(ACCESS_CHANGED_EVENT, accessChanged);
      window.removeEventListener(SESSION_ENDED_EVENT, ended);
      window.removeEventListener("focus", resync);
      document.removeEventListener("visibilitychange", resync);
    };
  }, []);
  /* Each read of the workspace is numbered, so an older read that answers late never
     replaces a newer one (a background refresh overtaken by a command's reload). */
  const reads = useRef(0);
  const lastRead = useRef(0);
  // Resolves with the fresh workspace (undefined when it could not be read).
  async function reload() {
    const n = ++reads.current;
    try {
      const fresh = await getWorkspace();
      if (n === reads.current) {
        setData(fresh);
        setError("");
        lastRead.current = Date.now();
      }
      return fresh;
    } catch (e) {
      if (n === reads.current) setError(e.message);
    }
  }
  useEffect(() => {
    if (user) reload();
  }, [user]);
  /* The scheduled SAP jobs (drawdown auto-settle, the daily collateral run, the EOD limit check) are
     the backend's own (server/index.mjs), in every SAP connection mode. */
  /* Once the workspace is in, the pick lists are read in the background (endpoints.js), so the
     sanction and drawdown forms open without waiting on SAP (human, 2026-11-12). */
  const prefetched = useRef("");
  useEffect(() => {
    if (!user || !data || prefetched.current === user.username) return;
    prefetched.current = user.username;
    prefetchLookups();
  }, [user, data]);
  /* Refresh visible screens on the normal polling interval. Clicks and returning to the
     tab only refresh when that interval has elapsed, rather than rereading SAP for every
     filter or tab. Hidden browser tabs pause their polling. Saves always reload. */
  const busyNow = useRef(false);
  busyNow.current = busy;
  useEffect(() => {
    if (!user) return;
    let running = false;
    const refresh = () => {
      if (running || busyNow.current || document.visibilityState === "hidden" || Date.now() - lastRead.current < POLL_MS) return;
      running = true;
      const n = ++reads.current;
      getWorkspace()
        .then((fresh) => {
          if (n !== reads.current) return;
          setData(fresh);
          lastRead.current = Date.now();
        }, () => {})
        .finally(() => (running = false));
    };
    const onClick = (e) => {
      const button = e.target.closest?.("button");
      if (!button || button.closest("[role=dialog], form, .vr-screen, .cq-dialog, .cq-modal")) return;
      refresh();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
    };
  }, [user]);
  useEffect(() => {
    if (notice) {
      // Long enough to read (and copy) an SAP number when the message carries one.
      const t = setTimeout(() => setNotice(""), /(No\.:?|Id) \S/.test(notice) ? 9000 : 4500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  const go = (p) => {
    setSidebarOpen(false);
    location.hash = p;
    const r = routeOf(p);
    setPage(r.page);
    setTab(r.tab);
  };
  async function act(action, payload = {}, close = true) {
    setBusy(true);
    try {
      const r = await runCommand(action, payload);
      await reload();
      /* Saved in LAS, but SAP's copy of the application was not updated: said in a
         dialog, not a notice that fades. */
      /* Success is the compact notice alone (human, 2026-10-29): the outcome and SAP's number.
         What went wrong beside it (SAP not updated, the deal not settled, the customer not
         emailed) opens in red, so it is read rather than missed. */
      const issues = [r.warning, r.email && !r.email.sent && r.email.note].filter(Boolean);
      if (issues.length) setModal({ type: "result", tone: "error", title: "Done, with a problem", lines: issues });
      else if (close) setModal(null);
      setNotice(successMessage(action, payload, r));
      return r;
    } catch (e) {
      setError(e.message);
      // The customer's Demat / Bank details are missing: a pop-up names them and takes the maker to update them.
      if (e.body?.details?.code === MISSING_CODE) setMissing(e.body.details);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  const run = (a, p) => act(a, p, false).catch(() => {});
  /* Idle: the screen's own clock. The token is dropped first, so the sign-out call cannot report a second ending. */
  useEffect(() => {
    if (!user) return undefined;
    let last = Date.now(),
      pinged = Date.now();
    // Activity renews the server's idle limit too (a call at most once a minute), so both clocks agree.
    const bump = () => {
      last = Date.now();
      if (last - pinged > 60000) {
        pinged = last;
        getCurrentUser().catch(() => {});
      }
    };
    const events = ["pointerdown", "keydown", "scroll", "touchstart"];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const tick = setInterval(() => {
      if (Date.now() - last < IDLE_MS) return;
      keepSessionToken("");
      setEndNote(IDLE_NOTE);
      setUser(null);
      setData(null);
      endSession().catch(() => {});
    }, 15000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      clearInterval(tick);
    };
  }, [user]);
  if (checking) return <Splash step="Opening LAS Central…" />;
  if (!user) return <LoginPage onLogin={(u) => (setEndNote(""), setUser(u))} theme={theme} setTheme={setTheme} notice={endNote} />;
  // The workspace being read: the app's own shape, shimmering (AppSkeleton); a failure, the splash with Retry.
  if (!data && !error) return <AppSkeleton />;
  if (!data)
    return (
      <Splash
        step="Loading your workspace from SAP…"
        error={error}
        onRetry={() => {
          setError("");
          reload();
        }}
      />
    );
  /* `after` runs with the command's result once the form has saved (optional);
     `columns` (optional, 3) lays the form out three fields to a row; `submit`
     (optional) names the save button; `confirm` (optional, { title, message, ok }) is asked
     before the save is sent (Form.jsx); `size` (optional) names the dialog's width (Modal.jsx
     wide: "narrow", "compact"…), else ModalHost works it out from the fields; `onCancel`
     (optional) runs when the form is closed without saving (Cancel, Esc, the backdrop); `gate` (optional, forms/detailsGate.js)
     holds the save while the customer's Demat or Bank details are missing. */
  const form = (title, action, fields, initial = {}, extra = {}, after, columns, submit, confirm, size, onCancel, gate) =>
    setModal({
      type: "form",
      title,
      action,
      fields,
      initial,
      extra,
      after,
      columns,
      submit,
      confirm,
      size,
      onCancel,
      gate,
    });
  const tabs = (items) => <Tabs items={items} active={tab} onSelect={setTab} />;
  async function signOut() {
    await endSession().catch(() => {});
    setUser(null);
    setData(null);
  }
  /* Built in layers: each helper reads what the layers before it provide. */
  let workspace = {
    user,
    data,
    page,
    go,
    tab,
    setTab,
    tabs,
    modal,
    setModal,
    notice,
    setNotice,
    error,
    setError,
    busy,
    reload,
    act,
    run,
    form,
    signOut,
    theme,
    setTheme,
    sidebarOpen,
    setSidebarOpen,
  };
  workspace = { ...workspace, ...workspaceModel(workspace) };
  workspace = { ...workspace, ...workflowForms(workspace) };
  workspace = { ...workspace, ...tableRows(workspace) };
  workspace = { ...workspace, ...tableColumns(workspace) };
  const Page = PAGES[page] || OverviewPage;
  return (
    <WorkspaceContext.Provider value={workspace}>
      <AppShell>
        <PageErrorBoundary key={page} name={(NAV.find((n) => n[0] === page) || NAV[0])[1]}>
          <Page />
        </PageErrorBoundary>
      </AppShell>
      {missing && (
        <MissingDetailsDialog
          issue={missing}
          onClose={() => setMissing(null)}
          onUpdated={(message) => {
            setMissing(null);
            setError("");
            setNotice(message);
          }}
        />
      )}
    </WorkspaceContext.Provider>
  );
}
