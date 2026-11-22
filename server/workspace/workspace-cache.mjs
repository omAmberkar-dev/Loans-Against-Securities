/*
 * Rate limit on the SAP reads behind the workspace (2026-11-21: LAS put a hard load on SAP). Building the
 * workspace reads about ten SAP lists, and every screen, prefetch and job asked for it again. Here:
 *
 *   - one read at a time: callers that ask while a read is running share its answer (no second read);
 *   - an answer is kept for WORKSPACE_CACHE_MS (default 20 s), so a burst of screens costs one read;
 *   - any SAP write (POST, PATCH, PUT, DELETE: client.mjs sapRequest) drops the kept answer, before and after
 *     the write, so the next read shows what was just saved.
 *
 * Every caller gets its own copy, so one request changing its workspace never changes another's.
 */
const TTL_MS = Math.max(0, Number(process.env.WORKSPACE_CACHE_MS ?? 20000) || 0);

let kept = null; // { at, value } — value is the snapshot as read, never handed out itself
let reading = null; // the read in progress, shared by everyone who asks meanwhile
let generation = 0; // bumped by every write, so a read that started before it is not kept

function copy(value) {
  // structuredClone skips non-enumerable properties, including the raw SAP rows.
  const sapRows = Object.getOwnPropertyDescriptor(value, "sapRows");
  const [workspace, rows] = structuredClone([value, sapRows?.value]);
  if (sapRows) Object.defineProperty(workspace, "sapRows", { ...sapRows, value: rows });
  return workspace;
}

export function invalidateWorkspace() {
  generation += 1;
  kept = null;
  reading = null;
}

export function cachedWorkspace(load) {
  if (TTL_MS > 0 && kept && Date.now() - kept.at < TTL_MS) return Promise.resolve(copy(kept.value));
  if (reading) return reading.then(copy);
  const started = generation;
  const read = Promise.resolve()
    .then(load)
    .then((value) => {
      // Kept only when it can be copied and no write happened while it was read.
      if (TTL_MS > 0 && started === generation) {
        try {
          kept = { at: Date.now(), value: copy(value) };
        } catch {
          kept = null;
        }
      }
      return value;
    });
  const shared = read.finally(() => {
    if (reading === shared) reading = null;
  });
  reading = shared;
  return shared.then(copy);
}