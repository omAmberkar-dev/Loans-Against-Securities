/*
 * Client-side downloads: CSV exports of a table, and plain text files.
 */
export function csv(name, cols, rows) {
  const esc = (x) =>
    '"' +
    String(x ?? "")
      .replace(/^[=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const text = [
    cols.map((c) => esc(c.label)).join(","),
    ...rows.map((r) =>
      cols.map((c) => esc(c.export ? c.export(r) : r[c.key])).join(","),
    ),
  ].join("\r\n");
  download(name + ".csv", "\uFEFF" + text, "text/csv;charset=utf-8");
}
export function download(name, text, type = "text/plain") {
  const u = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
