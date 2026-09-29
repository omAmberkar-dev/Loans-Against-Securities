/*
 * The one place the frontend talks HTTP. A payload makes the call a JSON POST;
 * a non-2xx response throws an Error carrying the server's message.
 */
export async function request(path, payload) {
  const r = await fetch("/api" + path, {
    credentials: "same-origin",
    ...(payload
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      : {}),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}
