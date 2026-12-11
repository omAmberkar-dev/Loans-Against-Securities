/*
 * Users & roles (docs/ROLE-BASED-USERS.md, step 3): the administrator's page, modelled on SAP's SU01 and PFCG.
 *
 *   Users   who may sign in, their details, and the roles they hold with valid from / to (SU01's Roles tab)
 *   Roles   each role's grants, area × activity (PFCG's Authorizations), or a composite role's roles
 *
 * Whitelisting: each tab shows only with its grant (userAdmin / roleAdmin display), its Save only with the edit grant.
 * A change takes effect at the user's next sign-in. The server refuses what this page hides.
 */
import React, { useEffect, useMemo, useState } from "react";
import { PasswordField } from "../components/PasswordField.jsx";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { ACTIVITIES, AREAS, COMMANDS, visibleActivity } from "../utils/authorizations.js";
import { Table } from "../components/Table.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import "../styles/accessAdmin.css";
import {
  createUser,
  deactivateUser,
  loadCatalog,
  loadRoles,
  loadUsers,
  saveRole,
  updateUser,
} from "../api/admin.js";

const today = () =>
  new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
const FOREVER = "9999-12-31";
const validNow = (a) => a.validFrom <= today() && today() <= a.validTo;

function Note({ error, ok }) {
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (ok)
    return (
      <p className="panel-note" role="status">
        {ok}
      </p>
    );
  return null;
}

/* ---------- Users ---------- */

const EMPTY_USER = {
  userId: "",
  name: "",
  email: "",
  department: "",
  designation: "",
  phone: "",
  password: "",
  active: true,
  roles: [],
};

function UserDialog({ user, roles, isNew, editable, self, onSaved, onClose }) {
  const [form, setForm] = useState({ ...EMPTY_USER, ...user, password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) =>
    setForm((f) => ({
      ...f,
      [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value,
    }));
  const setRole = (i, k, v) =>
    setForm((f) => ({
      ...f,
      roles: f.roles.map((r, j) => (j === i ? { ...r, [k]: v } : r)),
    }));
  const unused = roles.filter(
    (r) => !form.roles.some((a) => a.roleId === r.roleId),
  );

  async function save() {
    setBusy(true);
    setError("");
    try {
      const fields = {
        name: form.name,
        email: form.email,
        department: form.department,
        designation: form.designation,
        phone: form.phone,
        active: form.active,
      };
      if (form.password) fields.password = form.password;
      const saved = isNew
        ? await createUser({
            ...fields,
            userId: form.userId,
            password: form.password,
            roles: form.roles,
          })
        : await updateUser(user.userId, {
            ...fields,
            ...(!self && { roles: form.roles }),
          });
      onSaved(saved);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const input = (k, label, props = {}) => (
    <label className="field">
      <span>{label}</span>
      <input
        value={form[k] ?? ""}
        onChange={set(k)}
        disabled={!editable}
        {...props}
      />
    </label>
  );
  return (
    <Modal
      title={isNew ? "New LAS user" : `User ${user.userId}`}
      onClose={onClose}
      wide
      band={false}
    >
      <div className="form-grid">
        {isNew &&
          input("userId", "User id", {
            placeholder: "ananya.ops",
            autoComplete: "off",
          })}
        {input("name", "Full name")}
        {input("email", "Email", { type: "email" })}
        {input("phone", "Phone")}
        {input("department", "Department")}
        {input("designation", "Designation")}
        <label className="field">
          <span>{isNew ? "First password" : "New password (leave empty to keep)"}</span>
          <PasswordField
            value={form.password ?? ""}
            onChange={set("password")}
            disabled={!editable}
            autoComplete="new-password"
          />
        </label>
        {!isNew && (
          <label className="field checkbox switch-field">
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={form.active}
              onChange={set("active")}
              disabled={!editable || self}
            />
            <span>Active</span>
          </label>
        )}
      </div>
      <h4 className="section-label">Roles</h4>
      {self && (
        <p className="panel-note">
          You cannot change your own roles. Ask another administrator.
        </p>
      )}
      <table className="plain-table">
        <thead>
          <tr>
            <th>Role</th>
            <th>Valid from</th>
            <th>Valid to</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {form.roles.map((a, i) => (
            <tr key={a.roleId}>
              <td>{a.roleId}</td>
              <td>
                <input
                  type="date"
                  value={a.validFrom}
                  onChange={(e) => setRole(i, "validFrom", e.target.value)}
                  disabled={!editable || self}
                />
              </td>
              <td>
                <input
                  type="date"
                  value={a.validTo}
                  onChange={(e) => setRole(i, "validTo", e.target.value)}
                  disabled={!editable || self}
                />
              </td>
              <td>
                {editable && !self && (
                  <Button
                    small
                    secondary
                    danger
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        roles: f.roles.filter((_, j) => j !== i),
                      }))
                    }
                  >
                    Remove
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editable && !self && unused.length > 0 && (
        <select
          aria-label="Add a role"
          value=""
          onChange={(e) =>
            e.target.value &&
            setForm((f) => ({
              ...f,
              roles: [
                ...f.roles,
                {
                  roleId: e.target.value,
                  validFrom: today(),
                  validTo: FOREVER,
                },
              ],
            }))
          }
        >
          <option value="">Add a role…</option>
          {unused.map((r) => (
            <option key={r.roleId} value={r.roleId}>
              {r.roleId} · {r.description}
            </option>
          ))}
        </select>
      )}
      <Note error={error} />
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        {editable && (
          <Button loading={busy} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </Button>
        )}
      </footer>
    </Modal>
  );
}

/* The IAM-style Users page (human, 2026-12-11, after AWS IAM): a list with a selection box on each row, a
   "Deactivate" button and a "New user" button over it; a click on a user opens their own page: a summary, then
   Permissions (roles), Authorizations (what the roles add up to) and Security credentials. */

function StatusDot({ on, blocked }) {
  if (blocked) return <span className="iam-status off">Blocked</span>;
  return <span className={"iam-status " + (on ? "on" : "off")}>{on ? "Active" : "Inactive"}</span>;
}

const assignmentState = (a) => (validNow(a) ? "Active" : a.validFrom > today() ? "Scheduled" : "Expired");

/* Every grant a user's roles give today: a composite role adds its roles' grants, an inactive role adds none. */
function effectiveGrants(held, roles) {
  const byId = new Map(roles.map((r) => [r.roleId, r]));
  const seen = new Set();
  const grants = new Set();
  const walk = (id) => {
    const r = byId.get(id);
    if (!r || seen.has(id) || r.active === false) return;
    seen.add(id);
    if (r.composite) r.children.forEach(walk);
    else r.grants.forEach((g) => grants.add(g));
  };
  held.forEach(walk);
  return grants;
}

const canDeactivate = (u, me) => u.active && u.userId !== me && u.userId !== "system";

function UserPage({ user, roles, rolesKnown, editable, self, onBack, onChanged }) {
  const [tab, setTab] = useState("permissions");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({});
  const [draft, setDraft] = useState(user.roles);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  useEffect(() => setDraft(user.roles), [user]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(user.roles);
  const locked = !editable || user.userId === "system";
  const roleOf = (id) => roles.find((r) => r.roleId === id);
  const unused = roles.filter((r) => !draft.some((a) => a.roleId === r.roleId));
  const held = user.roles.filter(validNow).map((a) => a.roleId);
  const grants = useMemo(() => effectiveGrants(held, roles), [held.join(","), roles]);

  async function run(what, work, done) {
    setBusy(what);
    setError("");
    setOk("");
    try {
      const saved = await work();
      setOk(done);
      onChanged(saved);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }
  const startEdit = () => {
    setForm({
      name: user.name,
      email: user.email,
      phone: user.phone,
      department: user.department,
      designation: user.designation,
      active: user.active,
    });
    setEditing(true);
  };
  const saveDetails = async () => {
    const fields = self ? { ...form, active: undefined } : form;
    if (await run("details", () => updateUser(user.userId, fields), "Details are saved. They apply at the next sign-in.")) setEditing(false);
  };
  const saveRoles = () => run("roles", () => updateUser(user.userId, { roles: draft }), "Roles are saved. They apply at the next sign-in.");
  const resetPassword = async () => {
    if (await run("password", () => updateUser(user.userId, { password }), "The password is reset.")) setPassword("");
  };
  const setDate = (i, k, v) => setDraft((d) => d.map((a, j) => (j === i ? { ...a, [k]: v } : a)));
  const field = (k, label, props = {}) => (
    <label className="field">
      <span>{label}</span>
      <input value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} {...props} />
    </label>
  );

  const summary = [
    ["Name", user.name],
    ["Email", user.email],
    ["Phone", user.phone],
    ["Department", user.department],
    ["Designation", user.designation],
  ];
  const byArea = [...grants].reduce((m, g) => {
    const [area, activity] = g.split(":");
    m.set(area, [...(m.get(area) || []), activity]);
    return m;
  }, new Map());
  const everything = grants.has("*:*");

  return (
    <div className="iam-user">
      <nav className="iam-crumbs" aria-label="Breadcrumb">
        <button type="button" onClick={onBack}>
          Users
        </button>
        <span aria-hidden="true">›</span>
        <b>{user.userId}</b>
      </nav>
      <header className="iam-user-head">
        <h2>{user.userId}</h2>
        {editable && user.blocked && (
          <Button small loading={busy === "unblock"} onClick={() => run("unblock", () => updateUser(user.userId, { blocked: false, failedCount: 0 }), `${user.userId} is unblocked and can sign in again.`)}>
            Unblock
          </Button>
        )}
        {editable && !self && user.active && user.userId !== "system" && (
          <Button small secondary danger loading={busy === "deactivate"} onClick={() => run("deactivate", () => deactivateUser(user.userId), `${user.userId} is deactivated.`)}>
            Deactivate
          </Button>
        )}
      </header>
      <Note error={error} ok={ok} />
      <Panel title="Summary" action={!locked && !editing && <Button small secondary onClick={startEdit}>Edit</Button>}>
        {editing ? (
          <>
            <div className="form-grid">
              {field("name", "Full name")}
              {field("email", "Email", { type: "email" })}
              {field("phone", "Phone")}
              {field("department", "Department")}
              {field("designation", "Designation")}
              <label className="field checkbox switch-field">
                <input type="checkbox" role="switch" className="switch" checked={!!form.active} disabled={self} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                <span>Active</span>
              </label>
            </div>
            <footer className="iam-bar">
              <Button secondary onClick={() => setEditing(false)}>Cancel</Button>
              <Button loading={busy === "details"} onClick={saveDetails}>Save changes</Button>
            </footer>
          </>
        ) : (
          <dl className="iam-summary">
            {summary.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v || "—"}</dd>
              </div>
            ))}
            <div>
              <dt>Status</dt>
              <dd><StatusDot on={user.active} blocked={user.blocked} /></dd>
            </div>
            <div>
              <dt>Roles held today</dt>
              <dd>{held.length ? held.join(", ") : "—"}</dd>
            </div>
          </dl>
        )}
      </Panel>

      <Tabs
        items={[["permissions", `Permissions (${user.roles.length})`], ["authorizations", "Authorizations"], ["security", "Security credentials"]]}
        active={tab}
        onSelect={setTab}
      />

      {tab === "permissions" && (
        <Panel
          title="Roles"
          action={
            !locked && !self && unused.length > 0 && (
              <select
                aria-label="Add roles"
                value=""
                onChange={(e) => e.target.value && setDraft((d) => [...d, { roleId: e.target.value, validFrom: today(), validTo: FOREVER }])}
              >
                <option value="">Add roles…</option>
                {unused.map((r) => (
                  <option key={r.roleId} value={r.roleId}>
                    {r.roleId} · {r.description}
                  </option>
                ))}
              </select>
            )
          }
        >
          {self && <p className="panel-note">You cannot change your own roles. Ask another administrator.</p>}
          <table className="plain-table iam-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Description</th>
                <th>Valid from</th>
                <th>Valid to</th>
                <th>State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.map((a, i) => (
                <tr key={a.roleId}>
                  <td><b>{a.roleId}</b></td>
                  <td>{roleOf(a.roleId)?.description || "—"}</td>
                  <td><input type="date" value={a.validFrom} onChange={(e) => setDate(i, "validFrom", e.target.value)} disabled={locked || self} /></td>
                  <td><input type="date" value={a.validTo} onChange={(e) => setDate(i, "validTo", e.target.value)} disabled={locked || self} /></td>
                  <td><span className={"iam-state " + assignmentState(a).toLowerCase()}>{assignmentState(a)}</span></td>
                  <td>
                    {!locked && !self && (
                      <Button small secondary danger onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>Remove</Button>
                    )}
                  </td>
                </tr>
              ))}
              {!draft.length && (
                <tr>
                  <td colSpan={6} className="muted">No roles. This user can sign in but can do nothing.</td>
                </tr>
              )}
            </tbody>
          </table>
          {dirty && (
            <footer className="iam-bar">
              <Button secondary onClick={() => setDraft(user.roles)}>Discard</Button>
              <Button loading={busy === "roles"} onClick={saveRoles}>Save changes</Button>
            </footer>
          )}
        </Panel>
      )}

      {tab === "authorizations" && (
        <Panel title={`Effective authorizations${everything ? "" : ` (${grants.size})`}`}>
          {!rolesKnown ? (
            <p className="muted">You have no authorization to display roles, so what they add up to is not shown.</p>
          ) : everything ? (
            <p className="panel-note">This user holds every authorization (superuser).</p>
          ) : !grants.size ? (
            <p className="muted">The roles held today give no authorization.</p>
          ) : (
            <table className="plain-table iam-table">
              <thead>
                <tr>
                  <th>Area</th>
                  <th>Activities</th>
                </tr>
              </thead>
              <tbody>
                {[...byArea].map(([area, acts]) => (
                  <tr key={area}>
                    <td><b>{AREAS[area] || area}</b></td>
                    <td className="iam-chips">
                      {acts.includes("*") ? <span>All activities</span> : acts.map((a) => <span key={a}>{ACTIVITIES[a] || a}</span>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}

      {tab === "security" && (
        <Panel title="Security credentials">
          <dl className="iam-summary">
            <div>
              <dt>Sign-in</dt>
              <dd><StatusDot on={user.active} blocked={user.blocked} /></dd>
            </div>
            <div>
              <dt>Password</dt>
              <dd>Set by an administrator; LAS does not record when it was last changed.</dd>
            </div>
          </dl>
          {!locked ? (
            <div className="iam-reset">
              <label className="field">
                <span>New password</span>
                <PasswordField autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <Button loading={busy === "password"} disabled={!password} onClick={resetPassword}>Reset password</Button>
            </div>
          ) : (
            <p className="muted">You cannot reset this user's password.</p>
          )}
        </Panel>
      )}
    </div>
  );
}

function UsersTab({ can, me }) {
  const [users, setUsers] = useState(null);
  const [roles, setRoles] = useState([]);
  const [open, setOpen] = useState(null); // "new", while the New user dialog is open
  const [view, setView] = useState(null); // the user id whose page is open
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [query, setQuery] = useState("");
  const reload = () =>
    Promise.all([loadUsers(), can("roleDisplay") ? loadRoles() : Promise.resolve([])])
      .then(([u, r]) => (setUsers(u), setRoles(r)))
      .catch((e) => setError(e.message));
  useEffect(() => void reload(), []);
  const editable = can("userMaintain");

  const current = view && users?.find((u) => u.userId === view);
  if (current)
    return (
      <UserPage
        user={current}
        roles={roles}
        rolesKnown={can("roleDisplay")}
        editable={editable}
        self={current.userId === me}
        onBack={() => setView(null)}
        onChanged={() => reload()}
      />
    );

  const doable = (users || []).filter((u) => picked.includes(u.userId) && canDeactivate(u, me));
  async function deactivatePicked() {
    setBusy(true);
    setError("");
    setOk("");
    const done = [];
    try {
      for (const u of doable) {
        await deactivateUser(u.userId);
        done.push(u.userId);
      }
      setOk(`${done.join(", ")} ${done.length === 1 ? "is" : "are"} deactivated.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      setPicked([]);
      reload();
    }
  }
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const needle = query.trim().toLowerCase();
  const rows = (users || [])
    .filter(
      (u) =>
        !needle ||
        [u.userId, u.name, u.email, u.phone].some((v) => String(v || "").toLowerCase().includes(needle)),
    )
    .map((u) => {
      const held = u.roles.filter(validNow).map((a) => a.roleId);
      return { ...u, held: held.join(", ") || "—", roleCount: held.length, status: u.active ? "Active" : "Inactive" };
    });
  return (
    <Panel
      title={`Users${users ? ` (${users.length})` : ""}`}
      action={
        editable && (
          <div className="iam-actions">
            <Button small secondary danger disabled={!doable.length} loading={busy} onClick={deactivatePicked}>
              Deactivate{doable.length ? ` (${doable.length})` : ""}
            </Button>
            <Button small onClick={() => setOpen("new")}>New user</Button>
          </div>
        )
      }
    >
      <p className="iam-lede">A LAS user is a person who can sign in. Roles decide what they can do.</p>
      <Note error={error} ok={ok} />
      <div className="iam-search">
        <input
          type="search"
          aria-label="Search users by name, user name, email or phone"
          placeholder="Search by name, user name, email or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {needle && <span className="muted">{rows.length} of {(users || []).length} users</span>}
      </div>
      {users === null ? (
        <p className="muted">Loading users from SAP…</p>
      ) : (
        <Table
          name="LAS users"
          rows={rows}
          onRow={(r) => setView(r.userId)}
          cols={[
            ...(editable
              ? [
                  {
                    key: "pick",
                    label: "",
                    keep: true,
                    render: (r) => (
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.userId}`}
                        checked={picked.includes(r.userId)}
                        disabled={!canDeactivate(r, me)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggle(r.userId)}
                      />
                    ),
                  },
                ]
              : []),
            { key: "userId", label: "User name", link: true },
            { key: "name", label: "Name" },
            { key: "department", label: "Department" },
            { key: "email", label: "Email" },
            { key: "phone", label: "Phone" },
            { key: "held", label: "Roles held today" },
            { key: "roleCount", label: "Roles" },
            { key: "status", label: "Status", render: (r) => <StatusDot on={r.active} blocked={r.blocked} /> },
          ]}
        />
      )}
      {open && (
        <UserDialog
          user={EMPTY_USER}
          isNew
          roles={roles}
          editable={editable}
          self={false}
          onClose={() => setOpen(null)}
          onSaved={(u) => (setOpen(null), setOk(`${u.userId} is created. They can sign in now.`), reload())}
        />
      )}
    </Panel>
  );
}

/* ---------- Roles ---------- */

/* The role dialog groups the areas like the sidebar's sections; an area left out lands in "Other". */
const AREA_GROUPS = [
  ["Origination", ["customer", "customerRequest", "proposal", "collateral", "limit"]],
  ["Servicing", ["drawdown", "receipt", "allocation", "prepayment", "refund", "sale", "closure", "invoice", "margin"]],
  ["Monitoring and operations", ["monitoring", "payment", "operations"]],
  ["Administration", ["masterData", "settings", "tableLayout", "reports", "userAdmin", "roleAdmin", "audit", "session"]],
];
/* The area × activity pairs LAS checks somewhere; the others show a dash (unless the role already holds one). */
const USED_GRANTS = new Set(Object.values(COMMANDS).map(([area, activity]) => `${area}:${visibleActivity(activity)}`));

/* Activities that are not shown in the role table. Grants for them are kept on the role and saved unchanged. */
// The table shows Display, Create, Change and Delete. The rest are carried by them on the server (services/authorizations.mjs).
const HIDDEN_ACTIVITIES = new Set(["post", "run", "reveal", "maintain", "export", "login", "submit", "advance", "approve", "reject", "return", "sendBack", "reverse"]);

function RoleDialog({
  role,
  isNew,
  roles,
  catalog,
  editable,
  onSaved,
  onClose,
}) {
  const [form, setForm] = useState({
    roleId: "",
    description: "",
    composite: false,
    active: true,
    // Display is on for every role on the business areas (human, 2026-12-11).
    grants: Object.keys(catalog.areas).filter((a) => !["userAdmin", "roleAdmin", "audit", "session", "allocation"].includes(a)).map((a) => `${a}:display`),
    children: [],
    ...role,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const grants = useMemo(() => new Set(form.grants), [form.grants]);
  // Columns: the activities the role already holds, plus any the user turns on in this dialog. A new role
  // (or a superuser) starts with every column, so nothing is hidden before it has a grant.
  const [shownCols, setShownCols] = useState(() => {
    const held = role?.grants || [];
    const everyColumn = Object.keys(catalog.activities).filter((id) => !HIDDEN_ACTIVITIES.has(id));
    if (isNew || held.includes("*:*")) return new Set(everyColumn);
    return new Set(held.map((g) => g.split(":")[1]));
  });
  const showActivities = (ids) =>
    setShownCols((s) => (ids.every((id) => s.has(id)) ? s : new Set([...s, ...ids])));
  const toggleGrant = (g) => {
    if (!grants.has(g)) showActivities([g.split(":")[1]]);
    setForm((f) => ({
      ...f,
      grants: grants.has(g)
        ? f.grants.filter((x) => x !== g)
        : [...f.grants, g],
    }));
  };
  const toggleChild = (c) =>
    setForm((f) => ({
      ...f,
      children: f.children.includes(c)
        ? f.children.filter((x) => x !== c)
        : [...f.children, c],
    }));
  const areas = Object.entries(catalog.areas);
  const allActivities = Object.entries(catalog.activities);
  const sendableIds = allActivities.map(([id]) => id).filter((id) => !HIDDEN_ACTIVITIES.has(id));
  const activities = allActivities.filter(([id]) => shownCols.has(id) && !HIDDEN_ACTIVITIES.has(id));
  // A cell is a box when LAS uses it, or the role already holds it (so it never disappears when unticked).
  const initial = useMemo(() => new Set(role?.grants || []), [role]);
  // Display applies to every business area (human, 2026-12-11).
  const applicable = (area, activity) =>
    (activity === "display" && !["userAdmin", "roleAdmin", "audit", "session", "allocation"].includes(area)) ||
    USED_GRANTS.has(`${area}:${activity}`) ||
    initial.has(`${area}:${activity}`);
  const grouped = useMemo(() => {
    // Mandates is hidden until the NACH bank is connected (human, 2026-12-11).
    const known = Object.keys(catalog.areas).filter((id) => id !== "mandate");
    const placed = new Set();
    // An area with a dash in every column has nothing to grant, so it is left out of the table.
    const hasCell = (id) => sendableIds.some((activity) => applicable(id, activity));
    const out = AREA_GROUPS.map(([label, ids]) => {
      const list = ids.filter((id) => known.includes(id) && hasCell(id));
      list.forEach((id) => placed.add(id));
      return [label, list];
    });
    const rest = known.filter((id) => !placed.has(id) && hasCell(id));
    if (rest.length) out.push(["Other", rest]);
    return out.filter(([, list]) => list.length);
  }, [catalog, initial]);
  const setMany = (cells, on) => {
    if (on) showActivities(cells.map((g) => g.split(":")[1]));
    setForm((f) => {
      const keep = f.grants.filter((g) => !cells.includes(g));
      return { ...f, grants: on ? [...keep, ...cells] : keep };
    });
  };
  const allCells = sendableIds.flatMap((activity) => areas.filter(([area]) => applicable(area, activity)).map(([area]) => `${area}:${activity}`));
  const allOn = allCells.length > 0 && allCells.every((g) => grants.has(g));

  async function save() {
    setBusy(true);
    setError("");
    try {
      onSaved(await saveRole(form));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={isNew ? "New role" : `Manage Role : ${role.roleId}`}
      subtitle="Users & roles — Roles & authorization"
      onClose={onClose}
      wide
      band={false}
      className="role-dialog"
    >
      <div className="form-grid role-head">
        {isNew && (
          <label className="field">
            <span>Role id</span>
            <input
              value={form.roleId}
              onChange={(e) =>
                setForm({ ...form, roleId: e.target.value.toUpperCase() })
              }
              placeholder="SENIOR_OPS"
            />
          </label>
        )}
        <label className="field">
          <span>Description</span>
          <input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            disabled={!editable}
          />
        </label>
        {isNew && (
          <label className="field checkbox">
            <input
              type="checkbox"
              checked={form.composite}
              onChange={(e) =>
                setForm({ ...form, composite: e.target.checked })
              }
            />{" "}
            Composite role (contains other roles)
          </label>
        )}
        <label className="field checkbox switch-field">
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={form.active}
            onChange={(e) => setForm({ ...form, active: e.target.checked })}
            disabled={!editable}
          />
          <span>Active</span>
        </label>
      </div>
      {form.composite ? (
        <>
          <h4 className="section-label role-section">Roles it contains</h4>
          {(() => {
            const others = roles.filter((r) => r.roleId !== form.roleId);
            const needle = roleFilter.trim().toLowerCase();
            const shown = needle
              ? others.filter((r) => `${r.roleId} ${r.description}`.toLowerCase().includes(needle))
              : others;
            return (
              <div className="role-picker">
                <div className="role-picker-bar">
                  <input
                    type="search"
                    className="role-picker-search"
                    placeholder="Search roles by id or description"
                    aria-label="Search roles"
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value)}
                  />
                  <span className="role-picker-count" aria-live="polite">
                    {form.children.length} selected
                  </span>
                </div>
                <div className="role-cards">
                  {shown.map((r) => {
                    const on = form.children.includes(r.roleId);
                    return (
                      <label key={r.roleId} className={"role-card" + (on ? " on" : "") + (editable ? "" : " locked")}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => toggleChild(r.roleId)}
                          disabled={!editable}
                        />
                        <b>{r.roleId}</b>
                        <small>{r.description}</small>
                      </label>
                    );
                  })}
                  {!shown.length && <p className="role-picker-empty">No role matches “{roleFilter}”.</p>}
                </div>
              </div>
            );
          })()}
        </>
      ) : (
        <>
          {grants.has("*:*") && (
            <p className="panel-note role-section">
              This role holds every authorization (superuser).
            </p>
          )}
          {editable && (
            <label className="role-all">
              <input type="checkbox" checked={allOn} onChange={() => setMany(allCells, !allOn)} />
              <span>
                <b>Select every authorization</b>
                <small>Ticks every box in the grid below.</small>
              </span>
            </label>
          )}
          <div className="table-scroll">
            <table className="plain-table grant-grid">
              <thead>
                <tr>
                  <th>Area</th>
                  {activities.map(([id, label]) => (
                    <th key={id} title={id}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grouped.map(([groupLabel, ids]) => (
                  <React.Fragment key={groupLabel}>
                    {groupLabel !== "Origination" && (
                    <tr className="grant-group">
                      <th scope="row">{groupLabel}</th>
                      {activities.map(([activity, aLabel]) => {
                        const cells = ids.filter((a) => applicable(a, activity)).map((a) => `${a}:${activity}`);
                        if (!cells.length) return <td key={activity} />;
                        return (
                          <td key={activity}>
                            <input
                              type="checkbox"
                              aria-label={`${groupLabel}: all ${aLabel}`}
                              checked={cells.every((g) => grants.has(g))}
                              onChange={() => setMany(cells, !cells.every((g) => grants.has(g)))}
                              disabled={!editable}
                            />
                          </td>
                        );
                      })}
                    </tr>
                    )}
                    {ids.map((area) => (
                      <tr key={area}>
                        <th scope="row" title={area}>
                          {catalog.areas[area]}
                        </th>
                        {activities.map(([activity, aLabel]) => {
                          const g = `${area}:${activity}`;
                          if (!applicable(area, activity))
                            return (
                              <td key={activity} className="grant-none" aria-hidden="true">
                                —
                              </td>
                            );
                          return (
                            <td key={activity}>
                              <input
                                type="checkbox"
                                aria-label={`${catalog.areas[area]}: ${aLabel}`}
                                checked={grants.has(g)}
                                onChange={() => toggleGrant(g)}
                                disabled={!editable}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Note error={error} />
      {!form.composite && (
        <p className="role-foot-note">
          Display shows a page and its data. Each other activity is a separate authorization and appears only where LAS
          uses it; a dash means it does not apply. A change takes effect at the user's next sign-in.
        </p>
      )}
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Cancel
        </Button>
        {editable && (
          <Button loading={busy} onClick={save}>
            {busy ? "Saving…" : isNew ? "Add role" : "Save role"}
          </Button>
        )}
      </footer>
    </Modal>
  );
}

function RolesTab({ can }) {
  const [roles, setRoles] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const reload = () =>
    Promise.all([loadRoles(), loadCatalog()])
      .then(([r, c]) => (setRoles(r), setCatalog(c)))
      .catch((e) => setError(e.message));
  useEffect(() => void reload(), []);
  const editable = can("roleMaintain");
  const rows = (roles || []).map((r) => ({
    ...r,
    kind: r.composite ? "Composite" : "Single",
    holds: r.composite
      ? r.children.join(", ") || "—"
      : r.grants.includes("*:*")
        ? "Everything"
        : `${r.grants.length} authorizations`,
    status: r.active ? "Active" : "Inactive",
  }));
  return (
    <Panel
      title="Roles"
      action={
        editable && (
          <Button small onClick={() => setOpen("new")}>
            New role
          </Button>
        )
      }
    >
      <Note error={error} ok={ok} />
      {roles === null || !catalog ? (
        <p className="muted">Loading roles from SAP…</p>
      ) : (
        <Table
          name="LAS roles"
          rows={rows}
          onRow={(r) => setOpen(r)}
          cols={[
            { key: "roleId", label: "Role" },
            { key: "description", label: "Description" },
            { key: "kind", label: "Type" },
            { key: "holds", label: "Holds" },
            { key: "status", label: "Status" },
          ]}
        />
      )}
      {open && catalog && (
        <RoleDialog
          role={open === "new" ? {} : open}
          isNew={open === "new"}
          roles={roles}
          catalog={catalog}
          editable={editable}
          onClose={() => setOpen(null)}
          onSaved={(r) => (
            setOpen(null),
            setOk(
              `${r.roleId} is saved. Its users get the change at their next sign-in.`,
            ),
            reload()
          )}
        />
      )}
    </Panel>
  );
}

export function AccessAdminPage() {
  const { can, user } = useWorkspace();
  const tabs = [
    can("userDisplay") && ["users", "Users"],
    can("roleDisplay") && ["roles", "Roles"],
  ].filter(Boolean);
  const [tab, setTab] = useState(tabs[0]?.[0]);
  if (!tabs.length)
    return (
      <p className="muted">
        You have no authorization for user or role administration.
      </p>
    );
  return (
    <div className="access-admin-page">
      <Tabs items={tabs} active={tab} onSelect={setTab} />
      {tab === "roles" ? (
        <RolesTab can={can} />
      ) : (
        <UsersTab can={can} me={user.username} />
      )}
    </div>
  );
}
