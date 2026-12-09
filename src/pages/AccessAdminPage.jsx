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
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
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
        {input(
          "password",
          isNew ? "First password" : "New password (leave empty to keep)",
          { type: "password", autoComplete: "new-password" },
        )}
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

function UsersTab({ can, me }) {
  const [users, setUsers] = useState(null);
  const [roles, setRoles] = useState([]);
  const [open, setOpen] = useState(null); // a user, or "new"
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const reload = () =>
    Promise.all([
      loadUsers(),
      can("roleDisplay") ? loadRoles() : Promise.resolve([]),
    ])
      .then(([u, r]) => (setUsers(u), setRoles(r)))
      .catch((e) => setError(e.message));
  useEffect(() => void reload(), []);
  const editable = can("userMaintain");

  async function deactivate(u) {
    setError("");
    try {
      await deactivateUser(u.userId);
      setOk(`${u.userId} is deactivated.`);
      reload();
    } catch (e) {
      setError(e.message);
    }
  }
  const rows = (users || []).map((u) => ({
    ...u,
    held:
      u.roles
        .filter(validNow)
        .map((a) => a.roleId)
        .join(", ") || "—",
    status: u.active ? "Active" : "Inactive",
  }));
  return (
    <Panel
      title="Users"
      action={
        editable && (
          <Button small onClick={() => setOpen("new")}>
            New user
          </Button>
        )
      }
    >
      <Note error={error} ok={ok} />
      {users === null ? (
        <p className="muted">Loading users from SAP…</p>
      ) : (
        <Table
          name="LAS users"
          rows={rows}
          onRow={(r) => setOpen(r)}
          cols={[
            { key: "userId", label: "User id" },
            { key: "name", label: "Name" },
            { key: "department", label: "Department" },
            { key: "held", label: "Roles held today" },
            { key: "status", label: "Status" },
            ...(editable
              ? [
                  {
                    key: "act",
                    label: "",
                    render: (r) =>
                      r.active && r.userId !== me && r.userId !== "system" ? (
                        <Button
                          small
                          secondary
                          danger
                          onClick={(e) => (e.stopPropagation(), deactivate(r))}
                        >
                          Deactivate
                        </Button>
                      ) : null,
                  },
                ]
              : []),
          ]}
        />
      )}
      {open && (
        <UserDialog
          user={open === "new" ? EMPTY_USER : open}
          isNew={open === "new"}
          roles={roles}
          editable={editable && open?.userId !== "system"}
          self={open !== "new" && open.userId === me}
          onClose={() => setOpen(null)}
          onSaved={(u) => (
            setOpen(null),
            setOk(`${u.userId} is saved. Changes apply at their next sign-in.`),
            reload()
          )}
        />
      )}
    </Panel>
  );
}

/* ---------- Roles ---------- */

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
    grants: [],
    children: [],
    ...role,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const grants = useMemo(() => new Set(form.grants), [form.grants]);
  const toggleGrant = (g) =>
    setForm((f) => ({
      ...f,
      grants: grants.has(g)
        ? f.grants.filter((x) => x !== g)
        : [...f.grants, g],
    }));
  const toggleChild = (c) =>
    setForm((f) => ({
      ...f,
      children: f.children.includes(c)
        ? f.children.filter((x) => x !== c)
        : [...f.children, c],
    }));
  const areas = Object.entries(catalog.areas);
  const activities = Object.entries(catalog.activities);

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
          <h4 className="section-label role-section">Authorizations</h4>
          {grants.has("*:*") && (
            <p className="panel-note role-section">
              This role holds every authorization (superuser).
            </p>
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
                {areas.map(([area, label]) => (
                  <tr key={area}>
                    <th scope="row" title={area}>
                      {label}
                    </th>
                    {activities.map(([activity, aLabel]) => {
                      const g = `${area}:${activity}`;
                      return (
                        <td key={activity}>
                          <input
                            type="checkbox"
                            aria-label={`${label}: ${aLabel}`}
                            checked={grants.has(g)}
                            onChange={() => toggleGrant(g)}
                            disabled={!editable}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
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
