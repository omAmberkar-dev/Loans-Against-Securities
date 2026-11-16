/* node:url, as far as the server modules the frontend runs use it: their file addresses as text. */
export const fileURLToPath = (u) => String(u);
export const pathToFileURL = (p) => new URL(String(p), "file:///");
export default { fileURLToPath, pathToFileURL };
