/* node:crypto, as far as the server modules the frontend runs use it: random ids. */
import { Buffer } from "buffer";

export const randomUUID = () => globalThis.crypto.randomUUID();
export const randomBytes = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));
export default { randomUUID, randomBytes };
