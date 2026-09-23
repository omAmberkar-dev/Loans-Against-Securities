import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Menu,
  LayoutDashboard,
  Users,
  FileText,
  ShieldCheck,
  WalletCards,
  Layers,
  TrendingUp,
  AlertTriangle,
  Landmark,
  BarChart3,
  Settings,
  ChevronRight,
  Plus,
  ArrowRight,
  RefreshCw,
  LogOut,
  Sun,
  Moon,
  Bell,
  CheckCircle2,
  Download,
  Upload,
  ArrowUpRight,
  Building2,
  Activity,
  Clock,
  Search,
  Eye,
  EyeOff,
  Trash2,
} from "lucide-react";
import logo from "./fs-logo.png";
import {
  api,
  Badge,
  Button,
  Panel,
  Field,
  Table,
  Modal,
  Form,
  money,
  num,
  compact,
  day,
  date,
  dateTime,
  download,
  csv,
} from "./ui";
import "@fontsource-variable/inter";
import "./styles.css";
import "./login.css";
import "./shell.css";
import "./reports.css";
import { Login } from "./login";
import { Reports } from "./reports";
import { MasterData } from "./master-data";
const NAV = [
  ["overview", "Overview", LayoutDashboard],
  ["customers", "Customer onboarding", Users],
  ["proposals", "Applications & sanctions", FileText],
  ["collateral", "Collateral & pledges", ShieldCheck],
  ["loans", "Loans & drawdowns", WalletCards],
  ["collections", "Collections & invoicing", Landmark],
  ["risk", "Margin & risk monitor", Activity],
  ["masterdata", "Master data", Layers],
  ["accounting", "SAP accounting", Building2],
  ["reports", "Reports & audit", BarChart3],
  ["settings", "Settings & integrations", Settings],
];
const DESC = {
  overview:
    "A clear view of your lending portfolio, collateral and daily operations.",
  customers: "Onboard customers, review documents and track KYC readiness.",
  proposals:
    "Guide every application from assessment to sanction and disbursement.",
  collateral:
    "Manage pledged securities, confirmations, additions and releases.",
  loans: "Manage facilities, approve drawdowns and track each loan tranche.",
  collections: "Record receipts, allocate dues and manage interest invoicing.",
  risk: "Monitor drawing power, resolve shortfalls and manage collateral sales.",
  masterdata:
    "Approved securities, and every status code this workspace runs on.",
  accounting: "Review balanced accounting entries and simulated SAP postings.",
  reports:
    "Explore portfolio reports, workflow history and workbook requirements.",
  settings: "Configure lending policies and review external service readiness.",
};
const nf = (name, label, extra = {}) => ({ name, label, ...extra });
/*
 * The administrator's reset, in its own dialog because it is the only action in the
 * product that destroys data an operator cannot recreate by working. The confirmation is
 * typed rather than clicked — a second button is just another button, and this one cannot
 * be undone — and the server insists on the same word, so the dialog is a courtesy to the
 * administrator rather than the control itself.
 */
function ResetWorkspace({ onClose, onDone }) {
  const [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api("/admin/reset", { confirm });
      const removed = Object.values(r.removed).reduce((a, b) => a + b, 0);
      onDone(
        `Workspace reset · ${removed} record${removed === 1 ? "" : "s"} removed`,
      );
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Reset workspace data"
      subtitle="Administrator only · this cannot be undone"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="modal-body">
          <div className="notice amber">
            <AlertTriangle size={18} />
            <span>
              Every customer, application, pledge, loan, invoice, receipt,
              margin call, mandate, journal, notification and end-of-day run is
              removed, and customer codes start again at LASC-000001.
            </span>
          </div>
          <p className="reset-keeps">
            <b>Kept:</b> the loan products and their SAP product types, the
            securities master, the lending policy and every other master table,
            and the audit trail — which records this reset and what it removed.
            A customer already created in SAP stays in SAP: a business partner
            can be blocked or archived there, never deleted.
          </p>
          <Field
            label="Type RESET to confirm"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="RESET"
            autoComplete="off"
            spellCheck="false"
            required
          />
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <Button secondary type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button danger disabled={busy || confirm !== "RESET"}>
            <Trash2 size={15} />
            {busy ? "Resetting…" : "Reset workspace"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [user, setUser] = useState(null),
    [checking, setChecking] = useState(true),
    [data, setData] = useState(null),
    [page, setPage] = useState(location.hash.slice(1) || "overview"),
    [modal, setModal] = useState(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState(""),
    [theme, setTheme] = useState(
      () => localStorage.getItem("las-theme") || "light",
    );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("las-theme", theme);
  }, [theme]);
  useEffect(() => {
    api("/me")
      .then((r) => setUser(r.user))
      .catch(() => {})
      .finally(() => setChecking(false));
    const hash = () => {
      setPage(location.hash.slice(1) || "overview");
      setTab("");
    };
    window.addEventListener("hashchange", hash);
    return () => window.removeEventListener("hashchange", hash);
  }, []);
  async function reload() {
    try {
      setData(await api("/state"));
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    if (user) reload();
  }, [user]);
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(""), 4500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  const go = (p) => {
    setSidebarOpen(false);
    location.hash = p;
    setPage(p);
    setTab("");
  };
  async function act(action, payload = {}, close = true) {
    setBusy(true);
    try {
      const r = await api("/command", { action, payload });
      await reload();
      if (close) setModal(null);
      setNotice("Saved successfully.");
      return r;
    } catch (e) {
      setError(e.message);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  const run = (a, p) => act(a, p, false).catch(() => {});
  if (checking)
    return (
      <div className="loading">
        <RefreshCw className="spin" />
        Opening LAS Central…
      </div>
    );
  if (!user) return <Login onLogin={setUser} />;
  if (!data)
    return (
      <div className="loading">
        {error || "Loading your workspace…"}
        <Button onClick={reload}>Retry</Button>
      </div>
    );
  const maker = ["maker", "admin"].includes(user.role),
    checker = ["checker", "admin"].includes(user.role),
    // Mirrors permissions.customerOpsApprove / customerOpsReject in server/domain.mjs.
    operations = ["operations", "admin"].includes(user.role),
    admin = user.role === "admin";
  const customer = (id) => data.customers.find((c) => c.id === id),
    proposal = (id) => data.proposals.find((p) => p.id === id),
    security = (id) => data.securities.find((s) => s.id === id),
    product = (id) => data.products.find((p) => p.id === id),
    customerName = (pid) => customer(proposal(pid)?.customerId)?.name || pid;
  const customerFor = (pid) => customer(proposal(pid)?.customerId),
    customerCodeOf = (pid) => customerFor(pid)?.customerCode || "—";
  // Mirrors server/domain.mjs's kycDone: KYC has cleared once a customer is
  // Verified, whether or not operations has finalised the onboarding yet.
  const kycDone = (s) => s === "Verified" || s === "Ops approved";
  const options = (rows, label = "name") =>
    rows.map((r) => ({ value: r.id, label: r[label] || r.id }));
  const facilities = data.proposals.filter((p) => [70, 80].includes(p.stage));
  const facilityOptions = facilities.map((p) => ({
    value: p.id,
    label: `${p.id} · ${customer(p.customerId)?.name}`,
  }));
  const total = (key) =>
    Object.values(data.valuations).reduce((a, v) => a + v[key], 0);
  const pending = data.requests.filter((r) => r.status === "Pending"),
    openMargins = data.margins.filter((m) => m.status !== "Resolved");
  const form = (title, action, fields, initial = {}, extra = {}) =>
    setModal({ type: "form", title, action, fields, initial, extra });
  const newCustomer = () =>
    form("New customer", "customerCreate", [
      nf("name", "Customer name"),
      nf("type", "Customer type", {
        options: ["Individual", "Corporate"],
        default: "Individual",
      }),
      nf("pan", "PAN"),
      nf("email", "Email address", { type: "email" }),
      nf("phone", "Mobile number"),
      nf("address", "Address"),
      nf("gst", "GSTIN", { required: false }),
      nf("tan", "TAN", { required: false }),
      nf("lei", "LEI", { required: false }),
      nf("dematBank", "Demat bank"),
      nf("dpId", "DP ID"),
      nf("dematId", "Demat account / client ID"),
    ]);
  const newProposal = () =>
    form("New loan application", "proposalCreate", [
      nf("customerId", "Customer", { options: options(data.customers) }),
      nf("productId", "Loan product", { options: options(data.products) }),
      nf("requested", "Requested amount (₹)", { type: "number", min: 1 }),
      nf("rate", "Interest rate (% p.a.)", {
        type: "number",
        default: 12,
        min: 0.01,
        max: 50,
      }),
      nf("tenure", "Tenure (months)", { type: "number", default: 12, min: 1 }),
      nf("frequency", "Interest frequency", {
        options: ["Monthly", "Quarterly"],
        default: "Monthly",
      }),
      nf("repayment", "Repayment structure", {
        options: ["Bullet", "Installment"],
        default: "Bullet",
      }),
      nf("notes", "Notes", { type: "textarea", required: false }),
    ]);
  const addCollateral = (pid = "") =>
    form("Add collateral & initiate pledge", "collateralAdd", [
      nf("proposalId", "Application / facility", {
        options: data.proposals
          .filter((p) => ![90, 99].includes(p.stage))
          .map((p) => ({
            value: p.id,
            label: `${p.id} · ${customer(p.customerId)?.name}`,
          })),
        default: pid,
      }),
      nf("securityId", "Approved security", {
        options: options(data.securities.filter((s) => s.eligible)),
      }),
      nf("quantity", "Quantity / units", { type: "number", min: 0.001 }),
      nf("depository", "Depository / registrar", {
        options: ["NSDL", "CDSL", "RTA"],
        default: "NSDL",
      }),
      nf("reference", "Pledge instruction reference"),
      nf("expiry", "Collateral expiry", {
        type: "date",
        default: "2027-09-30",
      }),
    ]);
  /* Holdings on the same facility that have cleared the depository and are waiting to
     be confirmed — the only things that can stand in for a pledge being swapped out,
     because the lender can commit its own confirmation to the swap but not the DP's. */
  const substitutionOptions = (c) =>
    data.collateral
      .filter(
        (x) =>
          x.proposalId === c.proposalId &&
          x.id !== c.id &&
          x.status === "Pending" &&
          x.pledgeStage >= 3,
      )
      .map((x) => ({
        value: x.id,
        label: `${security(x.securityId)?.name} · ${x.quantity} units`,
      }));
  const drawdown = (pid = "") =>
    form("Request a drawdown", "drawdownRequest", [
      nf("proposalId", "Facility", { options: facilityOptions, default: pid }),
      nf("amount", "Drawdown amount (₹)", { type: "number", min: 1 }),
      nf("reference", "Beneficiary / bank reference"),
    ]);
  const receipt = (pid = "") =>
    form("Record a receipt", "receiptCreate", [
      nf("proposalId", "Facility", { options: facilityOptions, default: pid }),
      nf("amount", "Cash received (₹)", { type: "number", min: 0.01 }),
      nf("tds", "TDS amount (₹)", { type: "number", min: 0, default: 0 }),
      nf("reference", "Unique bank reference"),
      nf("principal", "Allocate surplus to principal", {
        type: "checkbox",
        default: true,
        hint: "Interest dues first, then principal using the configured allocation method.",
      }),
    ]);
  const securityForm = (s = {}) =>
    form(
      s.id ? "Update security & market price" : "Add approved security",
      "securitySave",
      [
        nf("name", "Security name"),
        nf("isin", "ISIN / identifier"),
        nf("classId", "SAP class ID"),
        nf("type", "Asset class", {
          options: [
            "Equity",
            "Equity MF",
            "Debt MF",
            "Insurance",
            "Fixed Deposit",
            "Bank Guarantee",
          ],
        }),
        nf("price", "Market price / NAV (₹)", { type: "number", min: 0.001 }),
        nf("priceDate", "Valuation date", { type: "date", default: day() }),
        nf("issuer", "Issuer / AMC", {
          hint: "Lines sharing an issuer are one exposure for the concentration cap.",
        }),
        nf("group", "SEBI classification", {
          options: ["Group 1", "Group 2", "Group 3"],
          default: "Group 1",
          hint: "Above the Group 1 threshold, only Group 1 shares carry cover.",
        }),
        nf("eligible", "Approved for lending", {
          type: "checkbox",
          default: true,
        }),
      ],
      s,
      s.id ? { id: s.id } : {},
    );
  const advance = (p) => {
    if ([31, 50].includes(p.stage))
      form(
        p.stage === 31 ? "Record fee collection" : "Record signed agreement",
        "proposalAdvance",
        [
          nf(
            "reference",
            p.stage === 31
              ? "Fee receipt reference"
              : "Signed agreement reference",
          ),
        ],
        {},
        { id: p.id },
      );
    else
      form(
        p.stage === 30 ? "Approve sanction" : "Advance application",
        "proposalAdvance",
        [
          nf("reference", "Review notes", {
            required: false,
            default: `Reviewed ${data.stages[p.stage]}`,
          }),
        ],
        {},
        { id: p.id },
      );
  };
  const approveRequest = (r) =>
    form(
      "Review " + r.type.toLowerCase() + " request",
      "requestDecide",
      [
        nf("decision", "Decision", {
          options: ["Approve", "Reject"],
          default: "Approve",
        }),
        nf("reason", "Review / rejection reason", { required: false }),
      ],
      {},
      { id: r.id },
    );
  const customerRows = data.customers.map((c) => ({
    ...c,
    documentsCount: c.documents.length,
  }));
  const proposalRows = data.proposals.map((p) => ({
    ...p,
    name: customer(p.customerId)?.name,
    customerCode: customer(p.customerId)?.customerCode || "—",
    product: product(p.productId)?.name,
    status: data.stages[p.stage],
    eligible: data.valuations[p.id].eligible,
    outstanding: data.valuations[p.id].outstanding,
  }));
  const colRows = data.collateral.map((c) => {
    /* Cover is what the valuation actually admits, after LTV, staleness, expiry, the
       Group 1 rule and any concentration write-down — not quantity times price. A
       holding the valuation does not carry (anything not yet confirmed) provides no
       cover, and reads as zero rather than as its market value. */
    const priced = data.valuations[c.proposalId]?.rows.find(
      (r) => r.id === c.id,
    );
    return {
      ...c,
      name: security(c.securityId)?.name,
      customer: customerName(c.proposalId),
      customerCode: customerCodeOf(c.proposalId),
      type: security(c.securityId)?.type,
      value: c.quantity * security(c.securityId)?.price,
      eligibleValue: priced?.eligibleValue || 0,
    };
  });
  const loanRows = data.loans.map((l) => ({
    ...l,
    name: customerName(l.proposalId),
    customerCode: customerCodeOf(l.proposalId),
    product: product(proposal(l.proposalId)?.productId)?.name,
    outstanding: l.principal + l.interest + l.accrued,
    risk:
      data.valuations[l.proposalId]?.shortfall > 0 ? "Margin call" : "Regular",
  }));
  const mc = [
    { key: "id", label: "Application ID" },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.customerId}</small>
        </>
      ),
    },
    { key: "customerCode", label: "Customer code" },
    { key: "product", label: "Product" },
    {
      key: "requested",
      label: "Requested (₹)",
      render: (r) => num(r.requested),
    },
    {
      key: "sanction",
      label: "Sanctioned (₹)",
      render: (r) => num(r.sanction),
    },
    {
      key: "eligible",
      label: "Drawing power (₹)",
      render: (r) => num(r.eligible),
    },
    {
      key: "outstanding",
      label: "Outstanding (₹)",
      render: (r) => num(r.outstanding),
    },
    {
      key: "createdAt",
      label: "Raised",
      render: (r) => date(r.createdAt),
      export: (r) => date(r.createdAt),
    },
    { key: "status", label: "Stage", render: (r) => <Badge>{r.status}</Badge> },
  ];
  const cc = [
    { key: "id", label: "Customer ID" },
    {
      key: "customerCode",
      label: "Customer code",
      render: (r) => r.customerCode || "—",
    },
    {
      key: "sapCustomer",
      label: "SAP customer",
      render: (r) => r.sapCustomer || "—",
    },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.email}</small>
        </>
      ),
    },
    { key: "type", label: "Type" },
    { key: "pan", label: "PAN" },
    { key: "phone", label: "Phone" },
    { key: "dematId", label: "Demat account" },
    { key: "documentsCount", label: "Documents" },
    {
      key: "dedupe",
      label: "Dedupe",
      render: (r) => <Badge>{r.dedupe}</Badge>,
    },
    {
      key: "status",
      label: "KYC status",
      render: (r) => <Badge>{r.status}</Badge>,
    },
  ];
  const lc = [
    { key: "id", label: "Loan / tranche" },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.proposalId}</small>
        </>
      ),
    },
    { key: "customerCode", label: "Customer code" },
    { key: "product", label: "Product" },
    {
      key: "principal",
      label: "Principal (₹)",
      render: (r) => num(r.principal),
    },
    {
      key: "interest",
      label: "Interest due (₹)",
      render: (r) => num(r.interest),
    },
    {
      key: "accrued",
      label: "Unbilled interest (₹)",
      render: (r) => num(r.accrued),
    },
    {
      key: "outstanding",
      label: "Total outstanding (₹)",
      render: (r) => num(r.outstanding),
    },
    {
      key: "penalCharged",
      label: "Penal charged (₹)",
      render: (r) => (r.penalCharged ? num(r.penalCharged) : "—"),
    },
    {
      key: "maturity",
      label: "Matures",
      render: (r) => date(r.maturity),
      export: (r) => date(r.maturity),
    },
    { key: "dpd", label: "DPD" },
    {
      key: "risk",
      label: "Risk status",
      render: (r) => <Badge>{r.risk}</Badge>,
    },
  ];
  const cols = [
    { key: "id", label: "Collateral ID" },
    {
      key: "name",
      label: "Security",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{security(r.securityId)?.isin}</small>
        </>
      ),
    },
    { key: "customer", label: "Customer" },
    { key: "customerCode", label: "Customer code" },
    { key: "quantity", label: "Quantity" },
    { key: "value", label: "Market value (₹)", render: (r) => num(r.value) },
    {
      key: "eligibleValue",
      label: "Cover value (₹)",
      render: (r) => num(r.eligibleValue),
    },
    { key: "depository", label: "Depository" },
    {
      key: "expiry",
      label: "Expires",
      // Compared as ISO, shown as DD-MM-YYYY.
      render: (r) => (
        <span className={r.expiry <= day() ? "danger-text" : ""}>
          {date(r.expiry)}
        </span>
      ),
    },
    {
      key: "status",
      label: "Pledge status",
      render: (r) => (
        <>
          <Badge>{r.status}</Badge>
          {r.status === "Pending" && (
            <small>{data.pledgeStages[r.pledgeStage]}</small>
          )}
        </>
      ),
    },
  ];
  const requestCols = [
    { key: "id", label: "Request" },
    { key: "type", label: "Type" },
    {
      key: "proposalId",
      label: "Facility",
      render: (r) => (
        <>
          {customerName(r.proposalId)}
          <small>{r.proposalId}</small>
        </>
      ),
    },
    { key: "amount", label: "Amount (₹)", render: (r) => num(r.amount) },
    {
      key: "createdAt",
      label: "Raised",
      render: (r) => date(r.createdAt),
      export: (r) => date(r.createdAt),
    },
    { key: "reference", label: "Reason / reference" },
    { key: "createdBy", label: "Maker" },
    {
      key: "status",
      label: "Status",
      render: (r) => <Badge>{r.status}</Badge>,
    },
  ];
  const tabs = (items) => (
    <div className="tabs">
      {items.map(([id, title]) => (
        <button
          className={(tab || items[0][0]) === id ? "active" : ""}
          key={id}
          onClick={() => setTab(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
  const stat = (title, value, caption, Icon, tone = "blue") => (
    <div className="stat">
      <div>
        <span>{title}</span>
        <i className={tone}>
          <Icon size={20} />
        </i>
      </div>
      <strong>{value}</strong>
      <small>{caption}</small>
    </div>
  );
  function overview() {
    const assets = ["Equity", "Debt MF", "Equity MF"];
    const distribution = assets.map((type) => ({
      type,
      value: colRows
        .filter((c) => c.type === type && c.status === "Pledged")
        .reduce((a, c) => a + c.value, 0),
    }));
    return (
      <>
        <div className="stats">
          {stat(
            "Outstanding portfolio",
            compact(total("outstanding")),
            `${data.loans.filter((l) => l.status === "Active").length} active loans & tranches`,
            WalletCards,
          )}
          {stat(
            "Pledged collateral",
            compact(total("market")),
            "Across approved securities",
            ShieldCheck,
            "teal",
          )}
          {stat(
            "Available drawing power",
            compact(total("available")),
            "Net of utilized facility limits",
            TrendingUp,
            "purple",
          )}
          {stat(
            "Margin shortfalls",
            data.proposals.filter((p) => data.valuations[p.id].shortfall > 0)
              .length,
            `${compact(total("shortfall"))} requires attention`,
            AlertTriangle,
            "amber",
          )}
        </div>
        <div className="dashboard-grid">
          <Panel
            title="Portfolio exposure"
            subtitle="Outstanding against eligible collateral · by customer"
            action={
              <span className="legend">
                <i />
                Outstanding <i />
                Drawing power
              </span>
            }
          >
            <div className="exposure-chart">
              {data.proposals
                .filter((p) => p.stage === 80)
                .map((p) => {
                  const v = data.valuations[p.id],
                    max = Math.max(
                      ...Object.values(data.valuations).map((v) =>
                        Math.max(v.eligible, v.outstanding),
                      ),
                    );
                  return (
                    <button
                      key={p.id}
                      className="exposure-row"
                      onClick={() => setModal({ type: "proposal", id: p.id })}
                    >
                      <span>
                        {customer(p.customerId)?.name}
                        <small>{product(p.productId)?.name}</small>
                      </span>
                      <div className="bar-pair">
                        <i
                          style={{ width: `${(v.outstanding / max) * 100}%` }}
                        />
                        <i style={{ width: `${(v.eligible / max) * 100}%` }} />
                      </div>
                      <b>
                        {compact(v.outstanding)}
                        <small>{v.ltv}% LTV</small>
                      </b>
                    </button>
                  );
                })}
            </div>
            <footer className="panel-summary">
              Total secured exposure <b>{money(total("outstanding"))}</b>
            </footer>
          </Panel>
          <Panel
            title="Needs your attention"
            subtitle="Next steps across your workspace"
          >
            {[
              [
                data.proposals.filter((p) => p.stage === 30).length +
                  " sanctions to review",
                "Check eligibility and approve limits",
                "proposals",
                FileText,
                "blue",
              ],
              [
                data.proposals.filter(
                  (p) => data.valuations[p.id].shortfall > 0,
                ).length + " facilities with shortfalls",
                "Run EOD and review margin calls",
                "risk",
                AlertTriangle,
                "amber",
              ],
              [
                pending.length + " requests awaiting approval",
                "Review drawdowns and servicing requests",
                "loans",
                WalletCards,
                "purple",
              ],
            ].map(([title, sub, target, Icon, tone]) => (
              <button
                className="attention"
                key={title}
                onClick={() => go(target)}
              >
                <i className={tone}>
                  <Icon size={19} />
                </i>
                <span>
                  <b>{title}</b>
                  <small>{sub}</small>
                </span>
                <ChevronRight size={17} />
              </button>
            ))}
          </Panel>
        </div>
        <div className="dashboard-grid lower">
          <Panel
            title="Application pipeline"
            subtitle="From application to disbursement"
            action={
              <button className="text-button" onClick={() => go("proposals")}>
                View applications <ArrowRight size={14} />
              </button>
            }
          >
            <div className="pipeline">
              {[
                [10, "Application"],
                [20, "Assessment"],
                [30, "Sanction"],
                [60, "Pledge"],
                [80, "Active"],
              ].map(([n, t], i) => (
                <div key={n}>
                  <span className={n === 80 ? "last" : ""}>0{i + 1}</span>
                  <strong>
                    {data.proposals.filter((p) => p.stage === n).length}
                  </strong>
                  <small>{t}</small>
                </div>
              ))}
            </div>
          </Panel>
          <Panel
            title="Collateral composition"
            subtitle="Pledged market value by asset class"
          >
            <div className="composition">
              <div
                className="donut"
                style={{
                  background: `conic-gradient(#3479d1 0 ${(distribution[0].value / (total("market") || 1)) * 100}%, #2baf9c 0 ${((distribution[0].value + distribution[1].value) / (total("market") || 1)) * 100}%, #9071d6 0 100%)`,
                }}
              >
                <div>
                  <b>{compact(total("market"))}</b>
                  <small>Market value</small>
                </div>
              </div>
              <div>
                {distribution.map((d, i) => (
                  <p key={d.type}>
                    <i
                      style={{
                        background: ["#3479d1", "#2baf9c", "#9071d6"][i],
                      }}
                    />
                    {d.type}
                    <b>{compact(d.value)}</b>
                  </p>
                ))}
              </div>
            </div>
          </Panel>
        </div>
        <Panel
          title="Recent applications"
          subtitle="Track your latest lending opportunities"
          action={
            maker && (
              <Button secondary onClick={newProposal}>
                <Plus size={15} />
                New application
              </Button>
            )
          }
        >
          <Table
            cols={mc}
            rows={proposalRows.slice(0, 6)}
            name="Applications"
            onRow={(r) => setModal({ type: "proposal", id: r.id })}
          />
        </Panel>
      </>
    );
  }
  function customers() {
    return (
      <>
        <div className="summary-strip">
          <span>
            <b>{data.customers.length}</b> Total customers
          </span>
          <span>
            <b>{data.customers.filter((c) => kycDone(c.status)).length}</b> KYC
            verified
          </span>
          <span>
            <b>
              {data.customers.filter((c) => c.status === "Verified").length}
            </b>{" "}
            Awaiting operations approval
          </span>
          <span>
            <b>
              {data.customers.filter((c) => c.status === "In review").length}
            </b>{" "}
            Awaiting review
          </span>
          <span>
            <b>{data.customers.filter((c) => c.status === "Draft").length}</b>{" "}
            Draft applications
          </span>
        </div>
        <Panel
          title="Customer directory"
          subtitle="Identity, documents and onboarding readiness"
          action={
            maker && (
              <Button onClick={newCustomer}>
                <Plus size={16} />
                New customer
              </Button>
            )
          }
        >
          <Table
            cols={cc}
            rows={customerRows}
            filters={["Draft", "In review", "Verified", "Ops approved"]}
            filterKey="status"
            name="Customers"
            onRow={(r) => setModal({ type: "customer", id: r.id })}
          />
        </Panel>
      </>
    );
  }
  function proposals() {
    return (
      <Panel
        title="Applications & sanctions"
        subtitle="Select an application to review its journey, collateral and approval history"
        action={
          maker && (
            <Button onClick={newProposal}>
              <Plus size={16} />
              New application
            </Button>
          )
        }
      >
        <Table
          cols={mc}
          rows={proposalRows}
          name="Applications"
          filterKey="status"
          filters={Object.values(data.stages)}
          onRow={(r) => setModal({ type: "proposal", id: r.id })}
        />
      </Panel>
    );
  }
  function collateral() {
    return (
      <>
        <div className="stats three">
          {stat(
            "Pledged market value",
            compact(total("market")),
            "Prices are illustrative",
            ShieldCheck,
          )}
          {stat(
            "Eligible collateral value",
            compact(total("eligible")),
            "After lending margins and eligibility checks",
            TrendingUp,
            "teal",
          )}
          {stat(
            "Pledges awaiting confirmation",
            data.collateral.filter((c) => c.status === "Pending").length,
            "Checker confirmation required",
            Clock,
            "amber",
          )}
        </div>
        <Panel
          title="Collateral register"
          subtitle="NSDL / CDSL pledges and registrar liens"
          action={
            maker && (
              <Button onClick={() => addCollateral()}>
                <Plus size={16} />
                Add collateral
              </Button>
            )
          }
        >
          <Table
            cols={cols}
            rows={colRows}
            name="Collateral"
            filterKey="status"
            filters={["Pending", "Pledged", "Released", "Sold"]}
            onRow={(r) => setModal({ type: "collateral", id: r.id })}
          />
        </Panel>
      </>
    );
  }
  function loans() {
    return (
      <>
        {tabs([
          ["loans", "Loan portfolio"],
          ["requests", `Approval queue (${pending.length})`],
        ])}
        {(tab || "loans") === "loans" ? (
          <Panel
            title="Loans & tranches"
            subtitle="Regular credit lines, tranche-based facilities and term loans"
            action={
              maker && (
                <Button onClick={() => drawdown()}>
                  <Plus size={16} />
                  Request drawdown
                </Button>
              )
            }
          >
            <Table
              cols={lc}
              rows={loanRows}
              name="Loans"
              onRow={(r) => setModal({ type: "proposal", id: r.proposalId })}
            />
          </Panel>
        ) : (
          <Panel
            title="Maker–checker workbench"
            subtitle="A request must be approved by someone other than its maker"
          >
            <Table
              cols={requestCols}
              rows={data.requests}
              name="Requests"
              filters={["Pending", "Approved", "Rejected"]}
              filterKey="status"
              onRow={(r) => setModal({ type: "request", id: r.id })}
            />
          </Panel>
        )}
      </>
    );
  }
  function collections() {
    return (
      <>
        {tabs([
          ["receipts", "Receipts & allocation"],
          ["invoices", "Interest invoices"],
          ["mandates", "Mandates & auto-debit"],
          ["servicing", "Loan servicing"],
        ])}
        {(tab || "receipts") === "receipts" ? (
          <Panel
            title="Receipt register"
            subtitle={`${data.settings.allocation} allocation · interest dues first, then principal`}
            action={
              maker && (
                <Button onClick={() => receipt()}>
                  <Plus size={16} />
                  Record receipt
                </Button>
              )
            }
          >
            <Table
              cols={[
                { key: "id", label: "Receipt" },
                {
                  key: "proposalId",
                  label: "Customer",
                  render: (r) => (
                    <>
                      {customerName(r.proposalId)}
                      <small>{r.proposalId}</small>
                    </>
                  ),
                },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "amount",
                  label: "Cash received (₹)",
                  render: (r) => num(r.amount),
                },
                { key: "tds", label: "TDS (₹)", render: (r) => num(r.tds) },
                {
                  key: "allocated",
                  label: "Allocated (₹)",
                  render: (r) => num(r.allocated),
                },
                {
                  key: "unallocated",
                  label: "Unallocated (₹)",
                  render: (r) => num(r.unallocated),
                },
                {
                  key: "date",
                  label: "Received",
                  render: (r) => date(r.date),
                  export: (r) => date(r.date),
                },
                { key: "reference", label: "Bank reference" },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={data.receipts.map((r) => ({
                ...r,
                customerCode: customerCodeOf(r.proposalId),
                allocated: (r.allocations || []).reduce(
                  (a, x) => a + x.amount,
                  0,
                ),
              }))}
              name="Receipts"
              onRow={(r) => setModal({ type: "receipt", id: r.id })}
            />
          </Panel>
        ) : tab === "invoices" ? (
          <Panel
            title="Interest invoices"
            subtitle="Consolidated interest across all tranches of a facility"
            action={
              maker && (
                <Button
                  onClick={() =>
                    form("Generate interest invoice", "invoice", [
                      nf("proposalId", "Facility", {
                        options: facilityOptions,
                      }),
                    ])
                  }
                >
                  <Plus size={16} />
                  Generate invoice
                </Button>
              )
            }
          >
            <Table
              cols={[
                { key: "id", label: "Invoice" },
                {
                  key: "proposalId",
                  label: "Customer",
                  render: (r) => customerName(r.proposalId),
                },
                { key: "customerCode", label: "Customer code" },
                { key: "kind", label: "Type" },
                {
                  key: "date",
                  label: "Invoice date",
                  render: (r) => date(r.date),
                  export: (r) => date(r.date),
                },
                {
                  key: "due",
                  label: "Due date",
                  render: (r) => (
                    <span
                      className={
                        r.balance > 0 && r.due < day() ? "danger-text" : ""
                      }
                    >
                      {date(r.due)}
                    </span>
                  ),
                },
                {
                  key: "amount",
                  label: "Invoiced (₹)",
                  render: (r) => num(r.amount),
                },
                {
                  key: "balance",
                  label: "Balance due (₹)",
                  render: (r) => num(r.balance),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={data.invoices.map((i) => ({
                ...i,
                customerCode: customerCodeOf(i.proposalId),
                kind: i.kind || "Interest",
              }))}
              name="Invoices"
              onRow={(r) => setModal({ type: "invoice", id: r.id })}
            />
          </Panel>
        ) : tab === "mandates" ? (
          <>
            <Panel
              title="e-NACH mandates"
              subtitle="An active mandate lets end-of-day collect billed interest without a further instruction"
              action={
                maker && (
                  <Button
                    onClick={() =>
                      form("Register an e-NACH mandate", "mandateRegister", [
                        nf("customerId", "Customer", {
                          options: options(
                            data.customers.filter(
                              (c) =>
                                kycDone(c.status) &&
                                !data.mandates.some(
                                  (m) =>
                                    m.customerId === c.id &&
                                    ["Pending", "Active"].includes(m.status),
                                ),
                            ),
                          ),
                        }),
                        nf("bank", "Sponsor bank"),
                        nf("accountLast4", "Account (last 4 digits)"),
                        nf("maxAmount", "Per-debit ceiling (₹)", {
                          type: "number",
                          min: 1,
                        }),
                      ])
                    }
                  >
                    <Plus size={16} />
                    Register mandate
                  </Button>
                )
              }
            >
              <Table
                cols={[
                  { key: "id", label: "Mandate" },
                  {
                    key: "customerId",
                    label: "Customer",
                    render: (r) => customer(r.customerId)?.name,
                  },
                  { key: "customerCode", label: "Customer code" },
                  { key: "umrn", label: "UMRN" },
                  { key: "bank", label: "Sponsor bank" },
                  {
                    key: "accountLast4",
                    label: "Account",
                    render: (r) => "•••• " + r.accountLast4,
                  },
                  {
                    key: "maxAmount",
                    label: "Per-debit ceiling (₹)",
                    render: (r) => num(r.maxAmount),
                  },
                  {
                    key: "createdAt",
                    label: "Registered",
                    render: (r) => date(r.createdAt),
                    export: (r) => date(r.createdAt),
                  },
                  {
                    key: "approvedBy",
                    label: "Activated by",
                    render: (r) => r.approvedBy || "—",
                  },
                  {
                    key: "status",
                    label: "Status",
                    render: (r) => <Badge>{r.status}</Badge>,
                  },
                  {
                    key: "action",
                    label: "",
                    render: (r) =>
                      checker &&
                      r.status === "Pending" && (
                        <button
                          className="text-button"
                          onClick={() => run("mandateApprove", { id: r.id })}
                        >
                          Activate
                        </button>
                      ),
                  },
                ]}
                rows={data.mandates.map((m) => ({
                  ...m,
                  customerCode: customer(m.customerId)?.customerCode || "—",
                }))}
                name="Mandates"
              />
              <p className="panel-note">
                A mandate is registered by a maker and activated by a checker,
                because an active mandate authorises money to leave a customer
                account without a further decision.
              </p>
            </Panel>
            <Panel
              title="Presentations"
              subtitle="Raised by end-of-day against due invoices; the sponsor bank answers overnight"
            >
              <Table
                cols={[
                  { key: "id", label: "Presentation" },
                  {
                    key: "proposalId",
                    label: "Customer",
                    render: (r) => customerName(r.proposalId),
                  },
                  { key: "customerCode", label: "Customer code" },
                  { key: "invoiceId", label: "Invoice" },
                  { key: "umrn", label: "UMRN" },
                  {
                    key: "amount",
                    label: "Amount (₹)",
                    render: (r) => num(r.amount),
                  },
                  { key: "presentedOn", label: "Presented" },
                  {
                    key: "settledOn",
                    label: "Answered",
                    render: (r) => r.settledOn || "—",
                  },
                  {
                    key: "status",
                    label: "Outcome",
                    render: (r) => <Badge>{r.status}</Badge>,
                  },
                  {
                    key: "reason",
                    label: "Return reason",
                    render: (r) => r.reason || "—",
                  },
                  {
                    key: "action",
                    label: "",
                    render: (r) =>
                      checker &&
                      r.status === "Presented" && (
                        <button
                          className="text-button"
                          onClick={() =>
                            form(
                              "Record presentation outcome",
                              "presentationResult",
                              [
                                nf("outcome", "Outcome", {
                                  options: ["Successful", "Bounced"],
                                  default: "Successful",
                                }),
                                nf("reason", "Return reason", {
                                  required: false,
                                  hint: "Required when the presentation is returned unpaid.",
                                }),
                              ],
                              {},
                              { id: r.id },
                            )
                          }
                        >
                          Record outcome
                        </button>
                      ),
                  },
                ]}
                rows={data.presentations.map((p) => ({
                  ...p,
                  customerCode: customerCodeOf(p.proposalId),
                }))}
                name="Presentations"
              />
              <p className="panel-note">
                A successful presentation books a receipt and allocates it
                exactly as a manual payment would. A return raises the
                configured charge as its own invoice and collects nothing.
              </p>
            </Panel>
          </>
        ) : (
          <Panel
            title="Servicing requests"
            subtitle="Waivers, refunds and principal prepayments require a checker"
          >
            <div className="action-cards">
              <button onClick={() => receipt()} disabled={!maker}>
                <WalletCards />
                <b>Principal repayment</b>
                <small>
                  Record a receipt and allocate surplus to principal.
                </small>
                <ArrowRight />
              </button>
              <button
                disabled={!maker}
                onClick={() =>
                  form("Request interest waiver", "waiverRequest", [
                    nf("proposalId", "Facility", { options: facilityOptions }),
                    nf("amount", "Waiver amount (₹)", { type: "number" }),
                    nf("reference", "Waiver reason"),
                  ])
                }
              >
                <FileText />
                <b>Interest waiver</b>
                <small>Request a waiver against billed interest dues.</small>
                <ArrowRight />
              </button>
              <button
                disabled={!maker}
                onClick={() =>
                  form("Request refund", "refundRequest", [
                    nf("proposalId", "Facility", { options: facilityOptions }),
                    nf("receiptId", "Unallocated receipt", {
                      options: options(
                        data.receipts.filter((r) => r.unallocated > 0),
                        "id",
                      ),
                    }),
                    nf("amount", "Refund amount (₹)", { type: "number" }),
                    nf("reference", "Refund reason / bank reference"),
                  ])
                }
              >
                <RefreshCw />
                <b>Customer refund</b>
                <small>Return unapplied funds with a reviewed request.</small>
                <ArrowRight />
              </button>
            </div>
            <Table
              cols={requestCols}
              rows={data.requests.filter((r) =>
                ["Waiver", "Refund"].includes(r.type),
              )}
              name="Servicing requests"
              onRow={(r) => setModal({ type: "request", id: r.id })}
            />
          </Panel>
        )}
      </>
    );
  }
  function risk() {
    const rows = data.proposals
      .filter((p) => p.stage === 80)
      .map((p) => ({
        id: p.id,
        name: customer(p.customerId)?.name,
        customerCode: customer(p.customerId)?.customerCode || "—",
        ...data.valuations[p.id],
        status: data.valuations[p.id].shortfall > 0 ? "Margin call" : "Regular",
      }));
    return (
      <>
        <div className="stats three">
          {stat(
            "Shortfall exposure",
            compact(total("shortfall")),
            "Outstanding above current drawing power",
            AlertTriangle,
            "amber",
          )}
          {stat(
            "Open margin calls",
            openMargins.length,
            "Review customer cure options",
            Bell,
          )}
          {stat(
            "Last end-of-day",
            data.runs[0]?.date || "Not run",
            "Interest accrual, DPD and limit checks",
            Clock,
            "teal",
          )}
        </div>
        {tabs([
          ["ltv", "Daily LTV monitor"],
          ["margin", "Margin calls"],
          ["stress", "Portfolio stress"],
          ["sales", "Securities sale"],
          ["eod", "End-of-day history"],
        ])}
        {(tab || "ltv") === "ltv" ? (
          <Panel
            title="Daily LTV & drawing power"
            subtitle="Stale, expired or ineligible collateral contributes zero drawing power"
            action={
              maker && (
                <Button
                  onClick={() =>
                    form("Run end-of-day", "eod", [
                      nf("date", "Business date", {
                        type: "date",
                        default: day(),
                      }),
                    ])
                  }
                >
                  <RefreshCw size={15} />
                  Run end-of-day
                </Button>
              )
            }
          >
            <Table
              cols={[
                { key: "id", label: "Facility" },
                { key: "name", label: "Customer" },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "market",
                  label: "Market value (₹)",
                  render: (r) => num(r.market),
                },
                {
                  key: "limit",
                  label: "Drawing power (₹)",
                  render: (r) => num(r.limit),
                },
                {
                  key: "maintenanceEligible",
                  label: "Maintenance value (₹)",
                  render: (r) => num(r.maintenanceEligible),
                },
                {
                  key: "outstanding",
                  label: "Outstanding (₹)",
                  render: (r) => num(r.outstanding),
                },
                { key: "ltv", label: "Actual LTV", render: (r) => r.ltv + "%" },
                {
                  key: "drawShortfall",
                  label: "Over drawing power (₹)",
                  render: (r) => (
                    <span className={r.drawShortfall ? "warn-text" : ""}>
                      {num(r.drawShortfall)}
                    </span>
                  ),
                },
                {
                  key: "shortfall",
                  label: "Margin shortfall (₹)",
                  render: (r) => (
                    <b className={r.shortfall ? "danger-text" : ""}>
                      {num(r.shortfall)}
                    </b>
                  ),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={rows}
              name="LTV report"
              onRow={(r) => setModal({ type: "proposal", id: r.id })}
            />
          </Panel>
        ) : tab === "margin" ? (
          <Panel
            title="Margin calls"
            subtitle="Repayment, additional collateral or controlled realization"
          >
            <Table
              cols={[
                { key: "id", label: "Margin call" },
                {
                  key: "proposalId",
                  label: "Customer",
                  render: (r) => customerName(r.proposalId),
                },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "shortfall",
                  label: "Shortfall (₹)",
                  render: (r) => num(r.shortfall),
                },
                {
                  key: "ltv",
                  label: "LTV",
                  render: (r) => r.ltv + "%",
                },
                {
                  key: "severity",
                  label: "Breach severity",
                  render: (r) => (r.severity ?? "—") + "%",
                },
                {
                  key: "opened",
                  label: "Opened",
                  render: (r) => date(r.opened),
                  export: (r) => date(r.opened),
                },
                {
                  key: "cureDays",
                  label: "Cure window",
                  render: (r) => (r.cureDays ?? "—") + " working days",
                },
                {
                  key: "due",
                  label: "Cure date",
                  render: (r) => date(r.due),
                  export: (r) => date(r.due),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={data.margins.map((m) => ({
                ...m,
                customerCode: customerCodeOf(m.proposalId),
              }))}
              name="Margin calls"
              onRow={(r) => setModal({ type: "margin", id: r.id })}
            />
          </Panel>
        ) : tab === "stress" ? (
          <StressPanel
            concentration={data.concentration}
            scenarios={data.scenarios}
            customerName={customerName}
            customerCodeOf={customerCodeOf}
            issuerOf={(id) => security(id)?.issuer || "—"}
          />
        ) : tab === "sales" ? (
          <Panel
            title="Collateral realization"
            subtitle="Invocation → sale order → broker confirmation → transfer → realization"
          >
            <Table
              cols={[
                { key: "id", label: "Sale instruction" },
                {
                  key: "proposalId",
                  label: "Customer",
                  render: (r) => customerName(r.proposalId),
                },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "security",
                  label: "Security",
                  render: (r) => r.security || "—",
                },
                { key: "quantity", label: "Quantity" },
                { key: "broker", label: "Broker" },
                {
                  key: "createdAt",
                  label: "Initiated",
                  render: (r) => date(r.createdAt),
                  export: (r) => date(r.createdAt),
                },
                { key: "settlementDate", label: "Settlement date" },
                {
                  key: "proceeds",
                  label: "Realized (₹)",
                  render: (r) => (r.proceeds ? num(r.proceeds) : "—"),
                },
                {
                  key: "status",
                  label: "Stage",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={data.sales.map((s) => ({
                ...s,
                customerCode: customerCodeOf(s.proposalId),
                security: security(
                  data.collateral.find((c) => c.id === s.collateralId)
                    ?.securityId,
                )?.name,
              }))}
              name="Sales"
              onRow={(r) => setModal({ type: "sale", id: r.id })}
            />
          </Panel>
        ) : (
          <Panel
            title="End-of-day runs"
            subtitle="One completed run per business date; repeated accrual cannot double charge"
          >
            <Table
              cols={[
                { key: "id", label: "Run ID" },
                {
                  key: "date",
                  label: "Business date",
                  render: (r) => date(r.date),
                  export: (r) => date(r.date),
                },
                { key: "actor", label: "Run by" },
                {
                  key: "invoiced",
                  label: "Invoices raised",
                  render: (r) => r.invoiced ?? "—",
                },
                {
                  key: "presented",
                  label: "Debits presented",
                  render: (r) => r.presented ?? "—",
                },
                {
                  key: "noticed",
                  label: "Notices drafted",
                  render: (r) => r.noticed ?? "—",
                },
                { key: "exceptions", label: "Open margin calls" },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
              ]}
              rows={data.runs}
              name="EOD runs"
            />
          </Panel>
        )}
      </>
    );
  }
  function securities() {
    return (
      <>
        <div className="notice info">
          <ShieldCheck size={18} />
          <span>
            Prices are local sample valuations. Update the valuation date and
            price before lending. Fixed deposits and bank guarantees have no
            configured lending value.
          </span>
        </div>
        <Panel
          title="Approved securities"
          subtitle="Security eligibility and valuation master"
          action={
            admin && (
              <Button onClick={() => securityForm()}>
                <Plus size={16} />
                Add security
              </Button>
            )
          }
        >
          <Table
            cols={[
              { key: "classId", label: "Class ID" },
              {
                key: "name",
                label: "Security",
                render: (r) => (
                  <>
                    <b>{r.name}</b>
                    <small>{r.isin}</small>
                  </>
                ),
              },
              { key: "type", label: "Asset class" },
              {
                key: "price",
                label: "Price / NAV (₹)",
                render: (r) => num(r.price),
              },
              {
                key: "priceDate",
                label: "Valuation date",
                render: (r) => date(r.priceDate),
                export: (r) => date(r.priceDate),
              },
              { key: "issuer", label: "Issuer" },
              {
                key: "ltv",
                label: "Lending value",
                render: (r) => r.ltv + "%",
              },
              {
                key: "maintenance",
                label: "Maintenance",
                render: (r) => r.maintenance + "%",
              },
              { key: "group", label: "SEBI group" },
              {
                key: "status",
                label: "Eligibility",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.securities.map((s) => {
              const ltv =
                {
                  Equity: data.settings.equityLtv,
                  "Equity MF": data.settings.equityMfLtv,
                  "Debt MF": data.settings.debtLtv,
                  Insurance: data.settings.insuranceLtv,
                }[s.type] || 0;
              return {
                ...s,
                ltv,
                maintenance: ltv
                  ? Math.min(95, ltv + data.settings.maintenanceBuffer)
                  : 0,
                status: s.eligible ? "Approved" : "Inactive",
              };
            })}
            name="Securities"
            onRow={
              admin
                ? securityForm
                : (r) => setModal({ type: "security", id: r.id })
            }
          />
        </Panel>
      </>
    );
  }
  function accounting() {
    return (
      <>
        <div className="notice info">
          <Landmark size={18} />
          <span>
            SAP simulation · Journal postings receive a SIM reference. No entry
            is sent to SAP.
          </span>
        </div>
        <div className="stats three">
          {stat(
            "Ready to post",
            data.journals.filter((j) => j.status === "Ready").length,
            "Awaiting accounting review",
            FileText,
          )}
          {stat(
            "Simulated postings",
            data.journals.filter((j) => j.status.startsWith("Posted")).length,
            "Stored with local reference numbers",
            Landmark,
            "teal",
          )}
          {stat(
            "Journal value",
            compact(data.journals.reduce((a, j) => a + j.amount, 0)),
            "Balanced debit and credit entries",
            BarChart3,
            "purple",
          )}
        </div>
        <Panel
          title="SAP posting workbench"
          subtitle="Product 23A · interest 1230 · disbursement flow 1106"
        >
          <Table
            cols={[
              { key: "id", label: "Journal" },
              { key: "entity", label: "Source reference" },
              { key: "debit", label: "Debit account" },
              { key: "credit", label: "Credit account" },
              {
                key: "amount",
                label: "Amount (₹)",
                render: (r) => num(r.amount),
              },
              { key: "flow", label: "Flow / condition" },
              {
                key: "date",
                label: "Entry date",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              {
                key: "sapRef",
                label: "SAP reference",
                render: (r) => r.sapRef || "—",
              },
              {
                key: "status",
                label: "Posting status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.journals}
            name="Journals"
            onRow={(r) => setModal({ type: "journal", id: r.id })}
          />
        </Panel>
      </>
    );
  }
  /* Master data hosts the existing securities screen as its first tree item, so the
     securities master keeps its own code and simply gains a home alongside the status
     tables rather than being duplicated. `tab` is the shared sub-navigation state the
     reports tree already uses. */
  function masterdata() {
    return (
      <MasterData
        data={data}
        view={tab}
        setView={setTab}
        securitiesScreen={securities}
      />
    );
  }
  function reports() {
    return (
      <Reports
        data={data}
        report={tab}
        setReport={setTab}
        customerRows={customerRows}
        proposalRows={proposalRows}
        loanRows={loanRows}
        collateralRows={colRows}
        customerColumns={cc}
        proposalColumns={mc}
        loanColumns={lc}
        collateralColumns={cols}
        open={setModal}
      />
    );
  }
  function settings() {
    return (
      <>
        <Panel
          title="Lending policy"
          subtitle="Workbook defaults, maintained by an administrator"
          action={
            admin && (
              <Button
                onClick={() =>
                  form(
                    "Edit lending policy",
                    "settingsSave",
                    [
                      nf("company", "Company"),
                      nf("equityLtv", "Equity LTV (%)", { type: "number" }),
                      nf("equityMfLtv", "Equity MF LTV (%)", {
                        type: "number",
                      }),
                      nf("debtLtv", "Debt MF LTV (%)", { type: "number" }),
                      nf("insuranceLtv", "Insurance lending value (%)", {
                        type: "number",
                      }),
                      nf("priceMaxAge", "Maximum price age (days)", {
                        type: "number",
                      }),
                      nf("marginDays", "Margin cure fallback (working days)", {
                        type: "number",
                        hint: "Used only when no cure band matches.",
                      }),
                      nf(
                        "maintenanceBuffer",
                        "Maintenance buffer (+% points)",
                        {
                          type: "number",
                          hint: "Added to each LTV to set the level at which a facility is called. Drawing stops at the LTV; the call comes at the LTV plus this.",
                        },
                      ),
                      nf("marginBands", "Cure bands (severity%:days)", {
                        hint: "Shortfall as a share of the maintenance value, smallest first. Example 2:7, 5:5, 10:3, 999:1.",
                      }),
                      nf("concentrationLimit", "Single security cap (%)", {
                        type: "number",
                        hint: "Share of a pool's market value one security may cover. 100 disables the cap.",
                      }),
                      nf("issuerConcentrationLimit", "Single issuer cap (%)", {
                        type: "number",
                        hint: "Cannot be tighter than the single security cap.",
                      }),
                      nf("penalRate", "Penal spread (+% p.a.)", {
                        type: "number",
                        hint: "Added to the contract rate for each day a facility is in default.",
                      }),
                      nf("group1Threshold", "Group 1 threshold (₹)", {
                        type: "number",
                        hint: "Above this sanction, only SEBI Group 1 shares carry cover.",
                      }),
                      nf("bounceCharge", "Mandate return charge (₹)", {
                        type: "number",
                      }),
                      nf("allocation", "Principal allocation", {
                        options: ["FIFO", "Proportional"],
                      }),
                      nf("lenderDemat", "Lender demat account"),
                      nf("holidays", "Holiday dates (comma separated)", {
                        required: false,
                      }),
                    ],
                    {
                      ...data.settings,
                      holidays: data.settings.holidays.join(","),
                      marginBands: data.settings.marginBands
                        .map((b) => `${b.upto}:${b.days}`)
                        .join(", "),
                    },
                  )
                }
              >
                Edit policy
              </Button>
            )
          }
        >
          <div className="settings-grid">
            {[
              ["Equity shares", data.settings.equityLtv + "% LTV"],
              ["Equity mutual funds", data.settings.equityMfLtv + "% LTV"],
              ["Debt mutual funds", data.settings.debtLtv + "% LTV"],
              ["Insurance", data.settings.insuranceLtv + "% surrender value"],
              ["Interest basis", "Actual / " + data.settings.dayBasis],
              ["Principal allocation", data.settings.allocation],
              [
                "Maintenance buffer",
                "+" + data.settings.maintenanceBuffer + " points over LTV",
              ],
              [
                "Cure bands",
                /* The last band is a catch-all with a nominal ceiling, so it reads as
                   "above the previous band" rather than as a literal 999%. */
                data.settings.marginBands
                  .map((b, i, all) =>
                    i === all.length - 1
                      ? `over ${all[i - 1]?.upto ?? 0}% → ${b.days}d`
                      : `to ${b.upto}% → ${b.days}d`,
                  )
                  .join(" · "),
              ],
              [
                "Concentration cap",
                data.settings.concentrationLimit >= 100
                  ? "Not applied"
                  : `${data.settings.concentrationLimit}% security · ${data.settings.issuerConcentrationLimit}% issuer`,
              ],
              ["Penal spread", "+" + data.settings.penalRate + "% p.a."],
              ["Group 1 threshold", money(data.settings.group1Threshold)],
              ["Price freshness", data.settings.priceMaxAge + " calendar days"],
              ["Lender demat", data.settings.lenderDemat],
            ].map(([a, b]) => (
              <div key={a}>
                <small>{a}</small>
                <b>{b}</b>
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title="Integration readiness"
          subtitle="Local simulation adapters; provider credentials and API contracts are required for live operation"
        >
          <div className="integration-grid">
            {[
              [
                "SAP S/4HANA",
                "Business partners, loan contracts & accounting",
                data.mode === "live"
                  ? "Live · business partner API"
                  : "Simulation",
              ],
              [
                "NSDL / CDSL",
                "Pledge confirmation, invocation & release",
                "Manual simulation",
              ],
              [
                "FS DataBridge",
                "NSE prices and AMFI NAV valuations",
                "Manual sample prices",
              ],
              [
                "Posidex / CCC",
                "Customer deduplication & common customer code",
                "Local dedupe only",
              ],
              [
                "KYC verification",
                "PAN, GST, TAN and LEI validation",
                "Document review",
              ],
              [
                "DocuSign & DMS",
                "Signed agreements & document management",
                "Local references",
              ],
              [
                "Email gateway",
                "Margin calls, expiry and broker instructions",
                "Drafts only",
              ],
              [
                "Payments & brokers",
                "Disbursement, refunds and sale realization",
                "Simulation",
              ],
            ].map(([a, b, c]) => (
              <div className="integration" key={a}>
                <div>
                  <Building2 size={20} />
                  <Badge>{c}</Badge>
                </div>
                <h3>{a}</h3>
                <p>{b}</p>
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title="SAP product mapping"
          subtitle="Customizing worksheet used as the initial reference"
        >
          <Table
            cols={[
              { key: "id", label: "LAS product" },
              { key: "name", label: "Description" },
              { key: "sap", label: "Configured SAP product" },
              { key: "referenceSap", label: "Sheet4 alternative" },
              {
                key: "rate",
                label: "Default annual rate",
                render: (r) => r.rate + "%",
              },
            ]}
            rows={data.products}
            name="Product mappings"
          />
        </Panel>
        {admin && (
          <Panel
            title="Danger zone"
            subtitle="Administrator only"
            className="danger-panel"
          >
            <div className="danger-zone">
              <div>
                <b>Reset workspace data</b>
                <p>
                  Clears every customer, application, pledge, loan, invoice,
                  receipt, margin call, mandate, journal, notification and
                  end-of-day run, so the workspace can be worked through from
                  nothing. The master tables stay: loan products and their SAP
                  product types, the securities master, the lending policy and
                  the status tables. The audit trail is append-only and is kept,
                  with the reset recorded in it.
                </p>
              </div>
              <Button danger onClick={() => setModal({ type: "reset" })}>
                <Trash2 size={15} />
                Reset workspace
              </Button>
            </div>
          </Panel>
        )}
      </>
    );
  }
  function detail() {
    const close = () => {
      setModal(null);
      setError("");
    };
    if (!modal) return null;
    if (modal.type === "reset")
      return (
        <ResetWorkspace
          onClose={close}
          onDone={async (message) => {
            await reload();
            setModal(null);
            setNotice(message);
          }}
        />
      );
    if (modal.type === "form")
      return (
        <Modal title={modal.title} onClose={close}>
          <Form
            fields={modal.fields}
            initial={modal.initial}
            onClose={close}
            onSubmit={(v) => act(modal.action, { ...v, ...modal.extra })}
          />
        </Modal>
      );
    let title = "",
      sub = "",
      body = null,
      actions = null;
    const details = (entries) => (
      <dl className="details-grid">
        {entries.map(([a, b]) => (
          <div key={a}>
            <dt>{a}</dt>
            <dd>{b || "—"}</dd>
          </div>
        ))}
      </dl>
    );
    if (modal.type === "customer") {
      const c = customer(modal.id);
      title = c.name;
      sub = c.id + " · Customer onboarding";
      body = (
        <>
          <div className="detail-heading">
            {c.customerCode && (
              <span className="mono">Code {c.customerCode}</span>
            )}
            {c.sapCustomer && <span className="mono">SAP {c.sapCustomer}</span>}
            <Badge>{c.status}</Badge>
            <Badge>{c.dedupe}</Badge>
          </div>
          {details([
            ["Customer type", c.type],
            ["PAN", c.pan],
            ["Email", c.email],
            ["Mobile", c.phone],
            ["Address", c.address],
            ["Demat bank", c.dematBank],
            ["DP ID", c.dpId],
            ["Demat account", c.dematId],
            ["Customer code", c.customerCode],
            ["SAP customer", c.sapCustomer],
            ["Verified by", c.verifiedBy],
            ["Operations approval", c.opsApprovedBy],
            [
              "City / State / Pincode",
              [c.city, c.state, c.pincode].filter(Boolean).join(" / "),
            ],
            [
              "GST / TAN / LEI",
              [c.gst, c.tan, c.lei].filter(Boolean).join(" / "),
            ],
          ])}
          <h3>Documents</h3>
          <div className="document-list">
            {c.documents.map((d) => (
              <a key={d.id} href={"/api/documents/" + d.id}>
                <FileText size={18} />
                <span>
                  {d.type}
                  <small>{d.name}</small>
                </span>
                <Download size={16} />
              </a>
            ))}
            {!c.documents.length && (
              <p className="muted">
                No documents uploaded. Seeded verified customers are
                illustrative records.
              </p>
            )}
          </div>
          {maker && ["Draft", "In review"].includes(c.status) && (
            <DocumentUpload
              customerId={c.id}
              onSave={(v) => act("documentAdd", v, false)}
            />
          )}
        </>
      );
      actions = (
        <>
          {maker && c.status === "Draft" && (
            <>
              <Button
                secondary
                onClick={() => run("customerDedupe", { id: c.id })}
              >
                Run local dedupe
              </Button>
              <Button onClick={() => run("customerSubmit", { id: c.id })}>
                Submit for review
              </Button>
            </>
          )}
          {checker && c.status === "In review" && (
            <Button onClick={() => run("customerApprove", { id: c.id })}>
              Approve customer
            </Button>
          )}
          {/* The operations gate. In live mode approving here creates the customer in
              SAP, which cannot be undone, so it is offered only on a verified customer
              and only to operations (or admin), exactly as the server permits it. */}
          {operations && c.status === "Verified" && (
            <>
              <Button
                secondary
                onClick={() =>
                  form(
                    "Reject customer",
                    "customerOpsReject",
                    [nf("reason", "Rejection reason")],
                    {},
                    { id: c.id },
                  )
                }
              >
                Reject for operations
              </Button>
              <Button onClick={() => run("customerOpsApprove", { id: c.id })}>
                Approve for operations
              </Button>
            </>
          )}
          {maker && (
            <Button secondary onClick={newProposal}>
              New application
            </Button>
          )}
        </>
      );
    }
    if (modal.type === "proposal") {
      const p = proposal(modal.id),
        v = data.valuations[p.id];
      title = p.id;
      sub = customer(p.customerId)?.name + " · " + product(p.productId)?.name;
      const stageIds = [10, 20, 30, 31, 40, 50, 60, 70];
      body = (
        <>
          <div className="detail-heading">
            <Badge>{data.stages[p.stage]}</Badge>
            <span>Created {date(p.createdAt)}</span>
          </div>
          <div className="journey">
            {stageIds.map((n, i) => (
              <div
                key={n}
                className={
                  p.stage > n ? "done" : p.stage === n ? "current" : ""
                }
              >
                <i>{p.stage > n ? <CheckCircle2 size={15} /> : i + 1}</i>
                <small>{data.stages[n]}</small>
              </div>
            ))}
          </div>
          <div className="detail-stats">
            <div>
              <small>Sanction limit</small>
              <b>{money(p.sanction)}</b>
            </div>
            <div>
              <small>Confirmed drawing power</small>
              <b>{money(v.limit)}</b>
            </div>
            <div>
              <small>Outstanding</small>
              <b>{money(v.outstanding)}</b>
            </div>
            <div>
              <small>Available to draw</small>
              <b>{money(v.available)}</b>
            </div>
          </div>
          {details([
            ["Requested amount", money(p.requested)],
            ["Interest rate", p.rate + "% p.a."],
            ["Tenure", p.tenure + " months"],
            ["Interest frequency", p.frequency],
            ["Repayment structure", p.repayment],
            ["Customer KYC", customer(p.customerId)?.status],
            ["Fee collection", p.feePaid ? "Recorded" : "Pending"],
            ["Agreement", p.agreement ? "Recorded" : "Pending"],
            ["Maker", p.createdBy],
            ["Sanction checker", p.approvedBy],
          ])}
          {v.shortfall > 0 && (
            <div className="error">
              Margin shortfall: {money(v.shortfall)}. Repay or add eligible
              collateral.
            </div>
          )}
          <h3>Linked collateral</h3>
          <Table
            cols={cols.filter((c) => c.key !== "customer")}
            rows={colRows.filter((c) => c.proposalId === p.id)}
            name="Linked collateral"
            onRow={(r) => setModal({ type: "collateral", id: r.id })}
          />
          <h3 className="section-label">Repayment schedule</h3>
          <Table
            cols={[
              { key: "loanId", label: "Loan / tranche" },
              { key: "number", label: "Installment" },
              {
                key: "due",
                label: "Due date",
                render: (r) => date(r.due),
                export: (r) => date(r.due),
              },
              {
                key: "amount",
                label: "Principal due (₹)",
                render: (r) => num(r.amount),
              },
              {
                key: "paid",
                label: "Principal applied (₹)",
                render: (r) => num(r.paid),
              },
            ]}
            rows={data.loans
              .filter((l) => l.proposalId === p.id)
              .flatMap((l) =>
                (l.schedule || []).map((r) => ({
                  ...r,
                  id: l.id + "-" + r.number,
                  loanId: l.id,
                })),
              )}
            name="Schedule"
          />
          <h3 className="section-label">Facility activity</h3>
          <div className="timeline">
            {data.audit
              .filter((a) => a.entity === p.id)
              .slice(0, 8)
              .map((a) => (
                <div key={a.id}>
                  <i />
                  <span>
                    <b>{a.action}</b>
                    <small>
                      {a.actor} · {new Date(a.at).toLocaleString()}
                    </small>
                  </span>
                </div>
              ))}
            {!data.audit.some((a) => a.entity === p.id) && (
              <small className="muted">
                No recorded workflow actions for this sample facility.
              </small>
            )}
          </div>
        </>
      );
      actions = (
        <>
          {p.stage < 70 && (p.stage === 30 ? checker : maker) && (
            <Button onClick={() => advance(p)}>
              {p.stage === 30
                ? "Approve sanction"
                : "Complete " + data.stages[p.stage]}
            </Button>
          )}
          {p.stage === 30 && checker && (
            <Button
              secondary
              onClick={() =>
                form(
                  "Reject sanction",
                  "proposalReject",
                  [nf("reference", "Rejection reason")],
                  {},
                  { id: p.id },
                )
              }
            >
              Reject sanction
            </Button>
          )}
          {maker && p.stage < 90 && (
            <Button secondary onClick={() => addCollateral(p.id)}>
              Add collateral
            </Button>
          )}
          {maker && [70, 80].includes(p.stage) && (
            <Button onClick={() => drawdown(p.id)}>Request drawdown</Button>
          )}
          {maker && [70, 80].includes(p.stage) && (
            <Button
              secondary
              onClick={() =>
                form(
                  "Request limit revision",
                  "limitRequest",
                  [
                    nf("amount", "New sanction limit (₹)", {
                      type: "number",
                      default: p.sanction,
                    }),
                    nf("reference", "Revision reason"),
                  ],
                  {},
                  { proposalId: p.id },
                )
              }
            >
              Revise limit
            </Button>
          )}
          {maker && p.stage === 80 && (
            <Button secondary onClick={() => receipt(p.id)}>
              Record receipt
            </Button>
          )}
          {p.approvedBy && (
            <Button
              secondary
              onClick={() =>
                download(
                  p.id + "-sanction.txt",
                  `LAS CENTRAL — SANCTION LETTER (SIMULATION)\nReference: ${p.id}\nBorrower: ${customer(p.customerId)?.name}\nProduct: ${product(p.productId)?.name}\nSanctioned limit: ${money(p.sanction)}\nInterest: ${p.rate}% p.a. Actual/365\nTenure: ${p.tenure} months\nInterest frequency: ${p.frequency}\nRepayment: ${p.repayment}\nDrawing is subject to verified KYC, fees, signed agreement, confirmed eligible pledge and current drawing power.\nApproved by: ${p.approvedBy}\nNot a legally executed loan agreement.`,
                )
              }
            >
              <Download size={14} />
              Sanction letter
            </Button>
          )}
          {checker && p.stage === 80 && (
            <Button
              secondary
              onClick={() =>
                form(
                  "Close facility",
                  "closeLoan",
                  [nf("reference", "Closure review notes")],
                  {},
                  { id: p.id },
                )
              }
            >
              Close facility
            </Button>
          )}
        </>
      );
    }
    if (modal.type === "collateral") {
      const c = data.collateral.find((c) => c.id === modal.id),
        s = security(c.securityId);
      title = s.name;
      sub = c.id + " · " + customerName(c.proposalId);
      body = (
        <>
          <Badge>{c.status}</Badge>
          {details([
            ["ISIN", s.isin],
            ["Class ID", s.classId],
            ["Quantity", c.quantity],
            ["Market price", money(s.price)],
            ["Market value", money(s.price * c.quantity)],
            ["Price date", date(s.priceDate)],
            ["Depository", c.depository],
            ["Pledge reference", c.reference],
            ["Expiry", date(c.expiry)],
            ["Maker", c.createdBy],
            ...(c.otpReference ? [["Borrower OTP", c.otpReference]] : []),
            ...(c.rejectionReason ? [["DP reason", c.rejectionReason]] : []),
            ...(c.substitutedFor ? [["Replaced", c.substitutedFor]] : []),
            ...(c.substitutedBy ? [["Replaced by", c.substitutedBy]] : []),
          ])}
          {c.status === "Pending" && (
            <>
              <h3>Depository pledge progress</h3>
              <ol className="pledge-flow">
                {data.pledgeStages.map((label, i) => (
                  <li
                    key={label}
                    className={
                      i < c.pledgeStage
                        ? "done"
                        : i === c.pledgeStage
                          ? "current"
                          : ""
                    }
                  >
                    <i aria-hidden="true" />
                    <span>{label}</span>
                  </li>
                ))}
                <li className={c.pledgeStage >= 3 ? "current" : ""}>
                  <i aria-hidden="true" />
                  <span>Cover confirmed</span>
                </li>
              </ol>
              <p className="muted">
                The depository participant approves last. Collateral carries no
                drawing power until that approval is confirmed here.
              </p>
            </>
          )}
          <div className="notice info">
            Pledge confirmation and release are recorded locally in simulation
            mode.
          </div>
        </>
      );
      actions = (
        <>
          {maker && c.status === "Pending" && c.pledgeStage < 3 && (
            <Button
              onClick={() =>
                c.pledgeStage === 1
                  ? form(
                      "Record borrower OTP confirmation",
                      "pledgeAdvance",
                      [nf("reference", "Borrower OTP reference")],
                      {},
                      { id: c.id },
                    )
                  : run("pledgeAdvance", { id: c.id })
              }
            >
              {
                [
                  "Capture borrower consent",
                  "Confirm borrower OTP",
                  "Send to depository participant",
                ][c.pledgeStage]
              }
            </Button>
          )}
          {checker && c.status === "Pending" && (
            <Button
              disabled={c.pledgeStage < 3}
              onClick={() => run("collateralConfirm", { id: c.id })}
            >
              Confirm pledge
            </Button>
          )}
          {checker && c.status === "Pending" && (
            <Button
              secondary
              onClick={() =>
                form(
                  "Record depository rejection",
                  "pledgeReject",
                  [nf("reason", "Rejection reason")],
                  {},
                  { id: c.id },
                )
              }
            >
              DP rejected
            </Button>
          )}
          {maker && c.status === "Pledged" && (
            <Button
              secondary
              onClick={() =>
                form(
                  "Request collateral release",
                  "releaseRequest",
                  [nf("reference", "Release reason")],
                  {},
                  { proposalId: c.proposalId, collateralId: c.id },
                )
              }
            >
              Request release
            </Button>
          )}
          {maker && c.status === "Pledged" && (
            <Button
              secondary
              disabled={!substitutionOptions(c).length}
              title={
                substitutionOptions(c).length
                  ? undefined
                  : "Add a replacement pledge and take it through the depository first."
              }
              onClick={() =>
                form(
                  "Substitute this holding",
                  "substituteRequest",
                  [
                    nf("incomingId", "Replacement holding", {
                      options: substitutionOptions(c),
                    }),
                    nf("reference", "Substitution reason"),
                  ],
                  {},
                  { proposalId: c.proposalId, collateralId: c.id },
                )
              }
            >
              Substitute
            </Button>
          )}
        </>
      );
    }
    if (modal.type === "request") {
      const r = data.requests.find((r) => r.id === modal.id);
      title = r.type + " request";
      sub = r.id;
      body = (
        <>
          <Badge>{r.status}</Badge>
          {details([
            ["Customer", customerName(r.proposalId)],
            ["Facility", r.proposalId],
            ["Amount", money(r.amount)],
            ["Maker", r.createdBy],
            ["Reference", r.reference],
            ["Created", date(r.createdAt)],
            ["Checker", r.approvedBy],
            ["Reason", r.reason],
          ])}
        </>
      );
      actions = checker && r.status === "Pending" && (
        <Button onClick={() => approveRequest(r)}>Review request</Button>
      );
    }
    if (modal.type === "receipt") {
      const r = data.receipts.find((r) => r.id === modal.id);
      title = "Receipt " + r.id;
      sub = customerName(r.proposalId);
      body = (
        <>
          <Badge>{r.status}</Badge>
          {details([
            ["Cash received", money(r.amount)],
            ["TDS", money(r.tds)],
            ["Unallocated", money(r.unallocated)],
            ["Reference", r.reference],
            ["Maker", r.createdBy],
            ["Principal allocation", r.principal ? "Enabled" : "Disabled"],
          ])}
          <h3>Appropriation details</h3>
          <Table
            cols={[
              { key: "type", label: "Due type" },
              { key: "reference", label: "Reference" },
              {
                key: "amount",
                label: "Allocated (₹)",
                render: (r) => num(r.amount),
              },
            ]}
            rows={r.allocations || []}
            name="Allocations"
          />
        </>
      );
      actions = checker && r.status === "Pending" && (
        <Button onClick={() => run("receiptAllocate", { id: r.id })}>
          Approve & allocate
        </Button>
      );
    }
    if (modal.type === "invoice") {
      const i = data.invoices.find((i) => i.id === modal.id);
      title = "Interest invoice";
      sub = i.id;
      body = (
        <>
          <Badge>{i.status}</Badge>
          {details([
            ["Borrower", customerName(i.proposalId)],
            ["Invoice date", date(i.date)],
            ["Due date", date(i.due)],
            ["Amount", money(i.amount)],
            ["Balance", money(i.balance)],
          ])}
        </>
      );
      actions = (
        <Button
          onClick={() =>
            download(
              i.id + ".txt",
              `LAS CENTRAL — INTEREST INVOICE\nSIMULATION\n${i.id}\nCustomer: ${customerName(i.proposalId)}\nFacility: ${i.proposalId}\nDate: ${date(i.date)}\nDue: ${date(i.due)}\nInterest: ${money(i.amount)}\nBalance: ${money(i.balance)}`,
            )
          }
        >
          <Download size={15} />
          Download invoice
        </Button>
      );
    }
    if (modal.type === "margin") {
      const m = data.margins.find((m) => m.id === modal.id);
      title = "Margin call " + m.id;
      sub = customerName(m.proposalId);
      body = (
        <>
          <Badge>{m.status}</Badge>
          {details([
            ["Shortfall", money(m.shortfall)],
            ["Actual LTV", m.ltv + "%"],
            ["Opened", date(m.opened)],
            ["Cure deadline", date(m.due)],
          ])}
          <div className="notice amber">
            Restore cover with a repayment or additional eligible pledge. Sale
            instructions become available after the configured cure period.
          </div>
          <h3>Indicative sale quantities</h3>
          <p className="muted">
            Based on current local prices and the collateral value released.
            Each row estimates selling that security alone, before broker fees
            or price slippage.
          </p>
          <Table
            name="Sale estimates"
            cols={[
              { key: "name", label: "Security" },
              { key: "quantity", label: "Estimated units" },
              {
                key: "proceeds",
                label: "Estimated proceeds (₹)",
                render: (r) => num(r.proceeds),
              },
              {
                key: "projectedShortfall",
                label: "Remaining shortfall (₹)",
                render: (r) => num(r.projectedShortfall),
              },
            ]}
            rows={colRows
              .filter(
                (c) => c.proposalId === m.proposalId && c.status === "Pledged",
              )
              .map((c) => ({
                id: c.id,
                name: c.name,
                ...data.saleQuotes[c.id],
              }))}
          />
        </>
      );
      actions = maker && m.status !== "Resolved" && (
        <>
          {m.status === "Open" && (
            <Button secondary onClick={() => run("marginNotice", { id: m.id })}>
              Prepare notice
            </Button>
          )}
          <Button secondary onClick={() => receipt(m.proposalId)}>
            Record repayment
          </Button>
          <Button onClick={() => addCollateral(m.proposalId)}>
            Add pledge
          </Button>
          <Button
            secondary
            disabled={day() < m.due}
            onClick={() =>
              form(
                "Initiate collateral sale",
                "saleCreate",
                [
                  nf("collateralId", "Pledged security", {
                    options: colRows
                      .filter(
                        (c) =>
                          c.proposalId === m.proposalId &&
                          c.status === "Pledged",
                      )
                      .map((c) => ({
                        value: c.id,
                        label: c.name + " · " + c.quantity + " units",
                      })),
                  }),
                  nf("quantity", "Quantity to sell", { type: "number" }),
                  nf("broker", "Approved broker reference"),
                ],
                {},
                { marginId: m.id },
              )
            }
          >
            Initiate sale
          </Button>
        </>
      );
    }
    if (modal.type === "sale") {
      const s = data.sales.find((s) => s.id === modal.id);
      title = "Securities realization";
      sub = s.id;
      body = (
        <>
          <Badge>{s.status}</Badge>
          {details([
            ["Customer", customerName(s.proposalId)],
            ["Quantity", s.quantity],
            ["Broker", s.broker],
            ["Maker", s.createdBy],
            ["Settlement date", date(s.settlementDate)],
            ["Proceeds", money(s.proceeds)],
          ])}
          <p className="muted">
            Each stage records a simulation reference. No instructions are sent
            to depositories or brokers.
          </p>
        </>
      );
      actions = checker && s.status !== "Completed" && (
        <Button
          onClick={() =>
            form(
              "Advance securities sale",
              "saleAdvance",
              [
                nf("reference", "Stage confirmation reference"),
                ...(s.step === 4
                  ? [nf("amount", "Realized proceeds (₹)", { type: "number" })]
                  : []),
              ],
              {},
              { id: s.id },
            )
          }
        >
          Complete current stage
        </Button>
      );
    }
    if (modal.type === "journal") {
      const j = data.journals.find((j) => j.id === modal.id);
      title = "Accounting journal";
      sub = j.id;
      body = (
        <>
          <Badge>{j.status}</Badge>
          {details([
            ["Debit", j.debit],
            ["Credit", j.credit],
            ["Amount", money(j.amount)],
            ["Source", j.entity],
            ["Flow / condition", j.flow],
            ["SAP reference", j.sapRef],
          ])}
        </>
      );
      actions = checker && j.status === "Ready" && (
        <Button onClick={() => run("journalPost", { id: j.id })}>
          Post in simulation
        </Button>
      );
    }
    if (modal.type === "security") {
      const s = security(modal.id);
      title = s.name;
      sub = s.isin;
      body = details([
        ["Class ID", s.classId],
        ["Type", s.type],
        ["Price", money(s.price)],
        ["Price date", date(s.priceDate)],
        ["Eligibility", s.eligible ? "Approved" : "Inactive"],
      ]);
    }
    if (modal.type === "notification") {
      const n = data.notifications.find((n) => n.id === modal.id);
      title = n.subject;
      sub = n.recipient;
      body = (
        <>
          <Badge>{n.status}</Badge>
          <p className="notification-body">{n.body}</p>
        </>
      );
      actions = (
        <Button
          onClick={() =>
            download(
              n.id + ".txt",
              `To: ${n.recipient}\nSubject: ${n.subject}\n\n${n.body}`,
            )
          }
        >
          Download draft
        </Button>
      );
    }
    return (
      <Modal
        title={title}
        subtitle={sub}
        wide={modal.type === "proposal"}
        onClose={close}
      >
        <div className="modal-body">
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {body}
        </div>
        <footer className="modal-foot">
          <Button secondary onClick={close}>
            Close
          </Button>
          <div className="button-row">{actions}</div>
        </footer>
      </Modal>
    );
  }
  const pages = {
    overview,
    customers,
    proposals,
    collateral,
    loans,
    collections,
    risk,
    masterdata,
    accounting,
    reports,
    settings,
  };
  const current = NAV.find((n) => n[0] === page) || NAV[0];
  return (
    <div className="app">
      {sidebarOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        id="workspace-navigation"
        className={"sidebar" + (sidebarOpen ? " open" : "")}
      >
        <a className="brand" href="#overview">
          <img src={logo} alt="Fourth Signal" />
          <div>
            <strong>LAS Central</strong>
            <small>Lending & collateral operations</small>
          </div>
        </a>
        <span className="workspace-label">Workspace</span>
        <nav>
          {NAV.map(([id, label, Icon]) => (
            <button
              key={id}
              title={label}
              className={page === id ? "active" : ""}
              onClick={() => go(id)}
            >
              <Icon size={18} />
              <span>{label}</span>
              {id === "loans" && pending.length > 0 && <b>{pending.length}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="workspace-state">
            <span>
              <i />
              Local workspace
            </span>
            <Badge>Simulation</Badge>
          </div>
          <p>
            From customer onboarding
            <br />
            to secured lending.
          </p>
          <div className="profile">
            <span className="avatar">{user.username[0].toUpperCase()}</span>
            <div>
              <b>{user.username[0].toUpperCase() + user.username.slice(1)}</b>
              <small>Operations {user.role}</small>
            </div>
            <button
              className="icon-button"
              aria-label="Sign out"
              title="Sign out"
              onClick={async () => {
                await api("/logout", {});
                setUser(null);
                setData(null);
              }}
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="Toggle navigation"
            aria-controls="workspace-navigation"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            <Menu size={20} />
          </button>
          <div className="breadcrumb">
            Workspace
            <ChevronRight size={14} />
            <b>{current[1]}</b>
          </div>
          <div className="topbar-tools">
            <span>
              <Building2 size={15} />
              {data.settings.company}
            </span>
            <i />
            <button
              aria-label="Refresh workspace"
              title="Refresh"
              className="icon-button"
              onClick={reload}
            >
              <RefreshCw size={16} className={busy ? "spin" : ""} />
            </button>
            {/* DSA's day/night switch: the icon shows what you GET by pressing it,
                and the word says the same thing, since an icon on its own leaves the
                current state ambiguous. aria-pressed reports whether dark is active. */}
            <button
              className="button secondary small theme-toggle"
              aria-pressed={theme === "dark"}
              title={
                theme === "light"
                  ? "Switch to night mode"
                  : "Switch to day mode"
              }
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
              {theme === "light" ? "Night" : "Day"}
            </button>
            <button
              aria-label="Open notifications"
              className="icon-button"
              onClick={() => {
                go("reports");
                setTab("notifications");
              }}
            >
              <Bell size={17} />
            </button>
            <span className="avatar">{user.username[0].toUpperCase()}</span>
          </div>
        </header>
        {/* What this workspace does to the world outside it. In live mode an operations
            approval creates a real, undeletable business partner in S/4HANA, so the
            banner says so in its own words rather than reassuring the reader. */}
        <div className={"simulation" + (data.mode === "live" ? " live" : "")}>
          {data.mode === "live" ? (
            <AlertTriangle size={14} />
          ) : (
            <ShieldCheck size={14} />
          )}
          <span>
            {data.mode === "live" ? (
              <>
                <b>SAP live</b> · Approving a customer creates a real business
                partner in S/4HANA, which can be blocked but never deleted.
                Depositories, market feeds and payments remain simulated.
              </>
            ) : (
              <>
                <b>Simulation workspace</b> · Illustrative data. SAP,
                depositories, market feeds and payments are not connected.
              </>
            )}
          </span>
          <button onClick={() => go("settings")}>
            View setup <ArrowUpRight size={13} />
          </button>
        </div>
        <main className="content">
          <header className="page-heading">
            <div>
              <span className="eyebrow">
                {page === "overview"
                  ? "Operations overview"
                  : "Lending & collateral management"}
              </span>
              <h1>
                {page === "overview"
                  ? "Your lending operations, at a glance."
                  : current[1]}
              </h1>
              <p>{DESC[page] || DESC.overview}</p>
            </div>
            <div className="heading-actions">
              {page === "overview" ? (
                <>
                  <span className="date-chip">
                    <Clock size={14} />
                    {new Date().toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </span>
                  {maker && (
                    <Button onClick={newProposal}>
                      <Plus size={16} />
                      New application
                    </Button>
                  )}
                </>
              ) : (
                <Badge>{user.role + " workspace"}</Badge>
              )}
            </div>
          </header>
          {error && (
            <div className="error global-error" role="alert">
              {error}
              <button onClick={() => setError("")} aria-label="Dismiss error">
                ×
              </button>
            </div>
          )}
          {(pages[page] || overview)()}
          <footer className="page-footer">
            <span>LAS Central · Fourth Signal</span>
            <span>Local demonstration · INR</span>
          </footer>
        </main>
      </div>
      {detail()}
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          {notice}
        </div>
      )}
    </div>
  );
}
/*
 * Portfolio stress and concentration.
 *
 * The standing -10/-20/-30 scenarios arrive with the workspace snapshot so the panel
 * has something to show immediately; moving the slider asks the server for that exact
 * shock. The request is a plain GET against a pure function, so there is nothing to
 * roll back if the operator drags the slider around — but responses can still land out
 * of order, so each one carries the shock it answered and a late reply for a shock the
 * operator has already moved off is dropped rather than painted.
 */
function StressPanel({
  concentration,
  scenarios,
  customerName,
  customerCodeOf,
  issuerOf,
}) {
  const [shock, setShock] = useState(-20);
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    api(`/scenario?shock=${shock}`)
      .then((r) => current && setResult(r))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [shock]);
  const shown = result && result.shock === shock ? result : null;
  return (
    <>
      <Panel
        title="Portfolio stress"
        subtitle="What a uniform fall in every pledged price would do to the book"
      >
        <div className="stress-control">
          <label htmlFor="stress-shock">Price shock</label>
          <input
            id="stress-shock"
            type="range"
            min={-60}
            max={0}
            step={5}
            value={shock}
            onChange={(e) => setShock(Number(e.target.value))}
          />
          <b>{shock}%</b>
        </div>
        {failed ? (
          <div className="notice amber">
            The scenario could not be calculated. Refresh the workspace and try
            again.
          </div>
        ) : !shown ? (
          <p className="muted">Calculating…</p>
        ) : (
          <>
            <div className="stats three">
              {[
                ["Exposure at risk", compact(shown.exposure)],
                ["Total shortfall", compact(shown.shortfall)],
                [
                  "Facilities breached",
                  `${shown.breaches} · ${shown.newBreaches} newly`,
                ],
              ].map(([label, value]) => (
                <div className="stat" key={label}>
                  <div>
                    <span>{label}</span>
                  </div>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            <Table
              name={`Stress ${shock}%`}
              cols={[
                { key: "id", label: "Facility" },
                {
                  key: "customerId",
                  label: "Customer",
                  render: (r) => customerName(r.id),
                },
                { key: "customerCode", label: "Customer code" },
                {
                  key: "outstanding",
                  label: "Outstanding (₹)",
                  render: (r) => num(r.outstanding),
                },
                {
                  key: "maintenanceEligible",
                  label: "Maintenance value (₹)",
                  render: (r) => num(r.maintenanceEligible),
                },
                {
                  key: "ltv",
                  label: "Stressed LTV",
                  render: (r) => r.ltv + "%",
                },
                {
                  key: "shortfall",
                  label: "Shortfall (₹)",
                  render: (r) => (
                    <b className={r.shortfall ? "danger-text" : ""}>
                      {num(r.shortfall)}
                    </b>
                  ),
                },
                {
                  key: "cureDays",
                  label: "Cure window",
                  render: (r) =>
                    r.shortfall ? r.cureDays + " working days" : "—",
                },
                {
                  key: "newBreach",
                  label: "Outcome",
                  render: (r) => (
                    <Badge>
                      {r.newBreach
                        ? "New breach"
                        : r.shortfall
                          ? "Already breached"
                          : "Within cover"}
                    </Badge>
                  ),
                },
              ]}
              rows={shown.facilities.map((f) => ({
                ...f,
                customerCode: customerCodeOf(f.id),
              }))}
            />
          </>
        )}
        <p className="panel-note">
          A uniform shock is a screening tool, not a forecast: a real fall is
          never evenly spread, and a concentrated pool will move further than
          the book. Read it alongside the concentration below.
        </p>
      </Panel>
      <Panel
        title="Standing scenarios"
        subtitle="Recalculated with every workspace refresh"
      >
        <Table
          name="Standing scenarios"
          cols={[
            { key: "shock", label: "Shock", render: (r) => r.shock + "%" },
            {
              key: "exposure",
              label: "Exposure (₹)",
              render: (r) => num(r.exposure),
            },
            {
              key: "market",
              label: "Collateral value (₹)",
              render: (r) => num(r.market),
            },
            {
              key: "shortfall",
              label: "Total shortfall (₹)",
              render: (r) => num(r.shortfall),
            },
            { key: "breaches", label: "Breached" },
            { key: "newBreaches", label: "Newly breached" },
          ]}
          rows={scenarios.map((sc) => ({ ...sc, id: String(sc.shock) }))}
        />
      </Panel>
      <Panel
        title="Concentration across the book"
        subtitle="Pledged cover on every active facility, by security and by issuer"
      >
        <Table
          name="Concentration by security"
          cols={[
            { key: "label", label: "Security" },
            { key: "issuer", label: "Issuer" },
            {
              key: "value",
              label: "Pledged value (₹)",
              render: (r) => num(r.value),
            },
            { key: "facilities", label: "Facilities" },
            {
              key: "share",
              label: "Share of book",
              render: (r) => (
                <b className={r.share >= 25 ? "warn-text" : ""}>{r.share}%</b>
              ),
            },
          ]}
          rows={concentration.securities.map((r) => ({
            ...r,
            id: r.key,
            issuer: issuerOf(r.key),
          }))}
        />
        <p className="panel-note">
          Concentration here is measured across the lender's whole book. The
          caps in lending policy act per facility, so a security can sit inside
          every facility's cap and still be a large share of this table.
        </p>
      </Panel>
    </>
  );
}
function DocumentUpload({ customerId, onSave }) {
  const [type, setType] = useState("PAN"),
    [file, setFile] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="upload-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setBusy(true);
        try {
          if (file.size > 2 * 1024 * 1024)
            throw new Error("File must be below 2 MB.");
          const content = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          await onSave({
            id: customerId,
            name: file.name,
            mime: file.type,
            type,
            content,
          });
          setFile(null);
          e.target.reset();
          setError("");
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Upload a document</h3>
      <div className="form-grid">
        <Field label="Document type">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {[
              "PAN",
              "Address proof",
              "COI",
              "MOA",
              "Agreement",
              "Collateral",
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        <Field label="PDF or image · maximum 2 MB">
          <input
            required
            type="file"
            accept="application/pdf,image/png,image/jpeg"
            onChange={(e) => setFile(e.target.files[0])}
          />
        </Field>
      </div>
      {error && <div className="error">{error}</div>}
      <Button disabled={busy || !file}>
        <Upload size={15} />
        {busy ? "Uploading…" : "Upload document"}
      </Button>
    </form>
  );
}
createRoot(document.getElementById("root")).render(<App />);
