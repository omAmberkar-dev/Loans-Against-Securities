import { readWorkspace } from "../db/workspace.repository.mjs";
import { DomainError } from "../services/index.mjs";

/* GET /api/documents/:id — a customer document as a download. Documents are stored in
   the workspace but left out of /api/state, so this is the only way to fetch one. */
export function downloadDocument({ res, url }) {
  const did = url.pathname.split("/").pop();
  const d = readWorkspace()
    .customers.flatMap((c) => c.documents)
    .find((d) => d.id === did);
  if (!d) throw new DomainError("Document not found.", 404);
  res.writeHead(200, {
    "Content-Type": d.mime,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  return res.end(Buffer.from(d.content, "base64"));
}
