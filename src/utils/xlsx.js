/*
 * The User Defined repayment schedule's spreadsheet, with no library (human, 2026-11-06:
 * "Excel upload + editable grid"; R004 ZFS_LMSDEMO_R004 is the reference). An .xlsx file is a
 * zip of XML parts: it is unzipped with the platform's own DecompressionStream and its first
 * worksheet read as text, as R004 reads it. A .csv file is read as it is.
 *
 *   readSheet(file)            → [[cell text, …], …]: the first worksheet's rows (or the CSV's)
 *   scheduleFromSheet(rows)    → { entries: [{ dueDate, principal }], skipped } (R004's columns:
 *                                found by a header holding "Date" and "Amount"/"Principal",
 *                                else A and B)
 *   sampleScheduleXlsx()       → Uint8Array: the sample file (the two headers, R004's layout)
 */

/* Made when first used, not on load: the module is bundled into every page. */
const encoder = { encode: (t) => new TextEncoder().encode(t) };
const decoder = { decode: (b) => new TextDecoder().decode(b) };

/* ── Reading ─────────────────────────────────────────────────────────────────────────────── */

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/* The zip's entries: name → { method, data (compressed bytes) }. */
function zipEntries(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("This is not an Excel (.xlsx) file.");
  const count = u16(bytes, eocd + 10);
  let at = u32(bytes, eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (u32(bytes, at) !== 0x02014b50) throw new Error("The Excel file is damaged (central directory).");
    const method = u16(bytes, at + 10),
      size = u32(bytes, at + 20),
      nameLen = u16(bytes, at + 28),
      extraLen = u16(bytes, at + 30),
      commentLen = u16(bytes, at + 32),
      local = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    entries.set(name, { method, data: bytes.subarray(start, start + size) });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflate({ method, data }) {
  if (method === 0) return decoder.decode(data);
  if (method !== 8) throw new Error("The Excel file uses a compression this screen cannot read.");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return decoder.decode(await new Response(stream).arrayBuffer());
}

const unescapeXml = (t) =>
  String(t)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");
const textOf = (xml) => [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join("");
const columnIndex = (ref) => [...String(ref).replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/* The first worksheet's rows; a numeric cell keeps its number (Excel dates are numbers). */
async function readXlsx(bytes) {
  const entries = zipEntries(bytes);
  const sheetName =
    (entries.has("xl/worksheets/sheet1.xml") && "xl/worksheets/sheet1.xml") ||
    [...entries.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort()[0];
  if (!sheetName) throw new Error("The Excel file has no worksheet.");
  const shared = entries.has("xl/sharedStrings.xml")
    ? [...(await inflate(entries.get("xl/sharedStrings.xml"))).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];
  const sheet = await inflate(entries.get(sheetName));
  const rows = [];
  for (const row of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells = [];
    for (const c of String(row[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1],
        inner = c[2] || "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "n";
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const value = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? textOf(inner) : v == null ? "" : unescapeXml(v);
      cells[ref ? columnIndex(ref) : cells.length] = { value, numeric: type === "n" && v != null };
    }
    rows.push(Array.from(cells, (x) => x || { value: "", numeric: false }));
  }
  return rows;
}

/* CSV, as LAS's own exports write it (comma separated, quotes doubled). */
function readCsv(text) {
  const rows = [];
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = "",
      quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") cells.push(cur), (cur = "");
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells.map((value) => ({ value: value.trim(), numeric: false })));
  }
  return rows;
}

/* A file the maker picked → its rows ([{ value, numeric }] per row). */
export async function readSheet(file) {
  const name = String(file?.name || "").toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith(".csv")) return readCsv(decoder.decode(bytes));
  if (!name.endsWith(".xlsx") && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error("Upload an Excel (.xlsx) or CSV file.");
  return readXlsx(bytes);
}

/* ── The schedule's columns ──────────────────────────────────────────────────────────────── */

const pad = (n) => String(n).padStart(2, "0");
/* An Excel date serial (days since 30-12-1899) or a written date → ISO, else "". */
export function sheetDate(cell) {
  const v = String(cell?.value ?? "").trim();
  if (!v) return "";
  if (cell?.numeric && /^\d+(\.\d+)?$/.test(v)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return "";
}

/*
 * The sheet's rows → schedule entries, R004's way: a first row with "Date" and "Amount" or
 * "Principal" names the columns (and is skipped); otherwise column A is the due date and B the
 * principal. Blank rows are skipped; a row whose date cannot be read is kept with its text, so
 * the grid shows it for the maker to correct, and counted in `unreadable`.
 */
export function scheduleFromSheet(rows) {
  let dateCol = 0,
    amountCol = 1,
    from = 0;
  const head = (rows[0] || []).map((c) => String(c?.value ?? "").toUpperCase());
  const d = head.findIndex((h) => h.includes("DATE")),
    a = head.findIndex((h) => h.includes("AMOUNT") || h.includes("PRINCIPAL"));
  if (d >= 0 || a >= 0) {
    if (d >= 0) dateCol = d;
    if (a >= 0) amountCol = a;
    from = 1;
  }
  const entries = [];
  let unreadable = 0;
  for (const row of rows.slice(from)) {
    const dateCell = row[dateCol],
      amountCell = row[amountCol];
    const rawDate = String(dateCell?.value ?? "").trim(),
      rawAmount = String(amountCell?.value ?? "").replace(/,/g, "").trim();
    if (!rawDate && !rawAmount) continue;
    const dueDate = sheetDate(dateCell);
    if (!dueDate) unreadable++;
    entries.push({ dueDate, principal: rawAmount, ...(dueDate ? {} : { dueDateText: rawDate }) });
  }
  return { entries, unreadable };
}

/* ── Writing: the sample file ────────────────────────────────────────────────────────────── */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const le = (n, size) => Array.from({ length: size }, (_, i) => (n >>> (8 * i)) & 0xff);

/* A zip of `files` ({ name: text }), stored (not compressed): every spreadsheet tool reads it. */
export function zipStored(files) {
  const parts = [],
    central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name),
      data = encoder.encode(text),
      crc = crc32(data);
    const common = [...le(20, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0x21, 2), ...le(crc, 4), ...le(data.length, 4), ...le(data.length, 4), ...le(nameBytes.length, 2), ...le(0, 2)];
    const local = Uint8Array.from([...le(0x04034b50, 4), ...common, ...nameBytes]);
    central.push(Uint8Array.from([...le(0x02014b50, 4), ...le(20, 2), ...common, ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(offset, 4), ...nameBytes]));
    parts.push(local, data);
    offset += local.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = Uint8Array.from([...le(0x06054b50, 4), ...le(0, 2), ...le(0, 2), ...le(central.length, 2), ...le(central.length, 2), ...le(size, 4), ...le(offset, 4), ...le(0, 2)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of all) out.set(p, at), (at += p.length);
  return out;
}

const escapeXml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/* A one-sheet .xlsx of `rows` (arrays of text), the first row bold on a pale blue fill. */
export function xlsxOf(rows, widths = []) {
  const ref = (col, row) => `${String.fromCharCode(65 + col)}${row}`;
  const sheetRows = rows
    .map((cells, r) => `<row r="${r + 1}">${cells.map((v, c) => `<c r="${ref(c, r + 1)}" t="inlineStr"${r === 0 ? ' s="1"' : ""}><is><t>${escapeXml(v)}</t></is></c>`).join("")}</row>`)
    .join("");
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
  return zipStored({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${MAIN}">${cols}<sheetData>${sheetRows}</sheetData></worksheet>`,
    "xl/styles.xml": `${XML}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF1D2D3E"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD1E8FF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`,
  });
}

/* R004's sample: the two headers, nothing else (an example row would be uploaded by mistake). */
export const SAMPLE_SCHEDULE_FILE = "Repayment_Schedule_Sample_Format.xlsx";
export const sampleScheduleXlsx = () => xlsxOf([["Due Date (dd-mm-yyyy)", "Principal Amount"]], [22, 20]);
