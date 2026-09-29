import { DomainError } from "../services/index.mjs";

/* At most ten sign-in attempts per client address per minute, counted in memory. */
const attempts = new Map();

export function throttleLogin(key) {
  const recent = (attempts.get(key) || []).filter(
    (t) => t > Date.now() - 60000,
  );
  if (recent.length >= 10)
    throw new DomainError(
      "Too many sign-in attempts. Try again in one minute.",
      429,
    );
  recent.push(Date.now());
  attempts.set(key, recent);
}
