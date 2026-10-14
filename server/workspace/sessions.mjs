/*
 * Signed-in sessions, keyed by the random token in the las_session cookie. Held in this
 * process's memory only: LAS keeps no database (human, 2026-10-14), so a server restart
 * signs everyone out.
 */
const sessions = new Map();

export function createSession(token, username, expires) {
  sessions.set(token, { username, expires });
}

/* The username behind an unexpired token, or undefined. An expired one is forgotten. */
export function findSessionUsername(token, now = Date.now()) {
  const s = sessions.get(token);
  if (!s) return undefined;
  if (s.expires <= now) {
    sessions.delete(token);
    return undefined;
  }
  return s.username;
}

export function deleteSession(token) {
  sessions.delete(token);
}
