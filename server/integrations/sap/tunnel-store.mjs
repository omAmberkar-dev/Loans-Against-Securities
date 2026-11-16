/*
 * Shared storage for the SAP tunnel (tunnel.mjs), for a host that runs the LAS server as several
 * processes at once (Azure Functions Flex Consumption: the browser's poll and its reply can reach
 * different processes, and a tab list kept in one process's memory then answers 404).
 *
 * A store is a tiny key → JSON document service:
 *   put(name, obj)    get(name) → obj | null    del(name) → true if it deleted, false if it was not there
 *   list(prefix) → [{ name, lastModified }]
 *
 * Blob store: one container (default "las-tunnel") of the storage account named by
 * TUNNEL_STORAGE_CONNECTION. It holds only transient documents (calls, replies, tab records) and is
 * swept by tunnel.mjs. The SAP login of the technical user is inside a call document for seconds, so
 * keep the container private (it is, by default).
 */

export function createBlobTunnelStore(connectionString, containerName = "las-tunnel") {
  let ready;
  const container = () =>
    (ready ||= (async () => {
      const { BlobServiceClient } = await import("@azure/storage-blob");
      const c = BlobServiceClient.fromConnectionString(connectionString).getContainerClient(containerName);
      await c.createIfNotExists();
      return c;
    })().catch((e) => {
      ready = null; // a failed start is tried again by the next call
      throw e;
    }));
  const notFound = (e) => e?.statusCode === 404 || e?.code === "BlobNotFound";
  return {
    async put(name, obj) {
      const data = Buffer.from(JSON.stringify(obj));
      await (await container()).getBlockBlobClient(name).upload(data, data.length, { blobHTTPHeaders: { blobContentType: "application/json" } });
    },
    async get(name) {
      try {
        return JSON.parse((await (await container()).getBlockBlobClient(name).downloadToBuffer()).toString("utf8"));
      } catch (e) {
        if (notFound(e)) return null;
        throw e;
      }
    },
    async del(name) {
      try {
        await (await container()).getBlockBlobClient(name).delete();
        return true;
      } catch (e) {
        if (notFound(e)) return false;
        throw e;
      }
    },
    async list(prefix) {
      const out = [];
      for await (const b of (await container()).listBlobsFlat({ prefix })) out.push({ name: b.name, lastModified: b.properties.lastModified?.getTime?.() || 0 });
      return out;
    },
  };
}

/* The same interface in memory: for tests (two "processes" sharing one store). */
export function createMemoryTunnelStore() {
  const docs = new Map(); // name → { json, at }
  return {
    async put(name, obj) {
      docs.set(name, { json: JSON.stringify(obj), at: Date.now() });
    },
    async get(name) {
      const d = docs.get(name);
      return d ? JSON.parse(d.json) : null;
    },
    async del(name) {
      return docs.delete(name);
    },
    async list(prefix) {
      return [...docs.entries()].filter(([n]) => n.startsWith(prefix)).map(([name, d]) => ({ name, lastModified: d.at }));
    },
  };
}
