/* Signed-in sessions, keyed by the random token in the las_session cookie. */
import { db } from "./connection.mjs";

export function createSession(token, username, expires) {
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(token, username, expires);
}

/* The username behind an unexpired token, or undefined. */
export function findSessionUsername(token, now = Date.now()) {
  return db
    .prepare("SELECT username FROM sessions WHERE token=? AND expires>?")
    .get(token, now)?.username;
}

export function deleteSession(token) {
  db.prepare("DELETE FROM sessions WHERE token=?").run(token);
}
