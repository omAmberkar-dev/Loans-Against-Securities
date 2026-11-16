/*
 * Stands in for server/integrations/sap/connection.mjs in the frontend build: whether SAP answers
 * is told by the calls themselves, made from this tab through the relay (as relay mode on the
 * server: connection.mjs), never by a probe of SAP's address.
 */
export async function sapConnection(now = Date.now()) {
  return { reachable: true, mode: "relay", checkedBy: "browser", checkedAt: new Date(now).toISOString() };
}
