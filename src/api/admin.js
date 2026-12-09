/* User and role administration (server/controllers/admin.controller.mjs). Errors carry the server's message. */
import { apiFetch } from "./client.js";

async function call(path, method = "GET", body) {
  const r = await apiFetch(path, {
    method,
    ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  let d = null;
  try {
    d = await r.json();
  } catch {
    // no body
  }
  if (!r.ok) {
    const e = new Error(d?.error || `The LAS server refused the request (HTTP ${r.status}).`);
    e.status = r.status;
    throw e;
  }
  return d;
}

export const loadCatalog = () => call("/admin/catalog");
export const loadRoles = () => call("/admin/roles").then((d) => d.roles);
export const saveRole = (role) => call(`/admin/roles/${encodeURIComponent(role.roleId)}`, "PUT", role).then((d) => d.role);
export const loadUsers = () => call("/admin/users").then((d) => d.users);
export const createUser = (user) => call("/admin/users", "POST", user).then((d) => d.user);
export const updateUser = (userId, change) => call(`/admin/users/${encodeURIComponent(userId)}`, "PATCH", change).then((d) => d.user);
export const deactivateUser = (userId) => call(`/admin/users/${encodeURIComponent(userId)}`, "DELETE").then((d) => d.user);
