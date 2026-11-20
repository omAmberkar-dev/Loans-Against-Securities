/*
 * A small PDF writer for LAS's documents (the sanction memo; human 2026-10-15): A4 pages of
 * text, rules and filled boxes in the PDF's own Helvetica and Helvetica-Bold, so no
 * library and no font file. Text is WinAnsi: ASCII plus the few marks LAS's own data
 * uses (· – — ‘ ’ “ ” •); any other character prints as "?", never a broken file.
 * Coordinates are measured from the top of the page, as a layout reads.
 */
export const A4 = { width: 595.28, height: 841.89 };
/* US Letter: the page of SAP's Adobe forms (the invoice sample, Invoice_FY_2026-_10000003.pdf). */
export const LETTER = { width: 612, height: 792 };

/* Helvetica and Helvetica-Bold advance widths (1/1000 em), ASCII 32–126 (Adobe AFM). */
const ASCII_WIDTHS = {
  F1: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611,
    778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556,
    556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ],
  F2: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611,
    778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611,
    611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  ],
};
/* The marks beyond ASCII: their WinAnsi byte and width in each font. */
const EXTRA = {
  "·": [0xb7, 278, 278],
  "–": [0x96, 556, 556],
  "—": [0x97, 1000, 1000],
  "‘": [0x91, 222, 278],
  "’": [0x92, 222, 278],
  "“": [0x93, 333, 500],
  "”": [0x94, 333, 500],
  "•": [0x95, 350, 350],
};
const printable = (c) => (c >= " " && c <= "~") || c in EXTRA;
const clean = (s) => [...String(s ?? "")].map((c) => (printable(c) ? c : "?")).join("");
const widthOf = (c, font) => (c in EXTRA ? EXTRA[c][font === "F2" ? 2 : 1] : ASCII_WIDTHS[font][c.charCodeAt(0) - 32]);
export const textWidth = (s, font = "F1", size = 10) => [...clean(s)].reduce((a, c) => a + widthOf(c, font), 0) * (size / 1000);
const esc = (s) => [...clean(s)].map((c) => (c in EXTRA ? String.fromCharCode(EXTRA[c][0]) : c === "\\" || c === "(" || c === ")" ? "\\" + c : c)).join("");
const n2 = (v) => (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, "");

/* Words → lines no wider than `width`. */
export function wrap(s, width, font = "F1", size = 10) {
  const out = [];
  let line = "";
  for (const w of clean(s).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${w}` : w;
    if (line && textWidth(next, font, size) > width) {
      out.push(line);
      line = w;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}
/* Text cut to a width, with "..." when cut. */
export function clip(s, width, font = "F1", size = 10) {
  let t = clean(s);
  if (textWidth(t, font, size) <= width) return t;
  while (t && textWidth(t + "...", font, size) > width) t = t.slice(0, -1);
  return t + "...";
}

/*
 * A document: page() starts a page; text, line and rect draw on the current one; bytes()
 * writes the file (catalog, pages, the two fonts, each page's content) as a Uint8Array.
 */
export function pdfDocument({ width = A4.width, height = A4.height } = {}) {
  const pages = [];
  let ops = null;
  const Y = (top) => n2(height - top);
  const color = ([r, g, b]) => `${n2(r)} ${n2(g)} ${n2(b)}`;
  return {
    width,
    height,
    page() {
      ops = [];
      pages.push(ops);
    },
    /* rgb: the text's colour (default black), put back to black after. */
    text(x, top, s, { font = "F1", size = 10, align = "left", rgb = null } = {}) {
      const w = textWidth(s, font, size);
      const dx = align === "right" ? w : align === "center" ? w / 2 : 0;
      ops.push(`${rgb ? `${color(rgb)} rg ` : ""}BT /${font} ${size} Tf ${n2(x - dx)} ${Y(top)} Td (${esc(s)}) Tj ET${rgb ? " 0 0 0 rg" : ""}`);
    },
    line(x1, top1, x2, top2, { width: lw = 0.6, rgb = [0.75, 0.75, 0.75], dash = null } = {}) {
      ops.push(`${color(rgb)} RG ${n2(lw)} w ${dash ? `[${dash.map(n2).join(" ")}] 0 d ` : ""}${n2(x1)} ${Y(top1)} m ${n2(x2)} ${Y(top2)} l S${dash ? " [] 0 d" : ""}`);
    },
    rect(x, top, w, h, rgb) {
      ops.push(`${color(rgb)} rg ${n2(x)} ${Y(top + h)} ${n2(w)} ${n2(h)} re f 0 0 0 rg`);
    },
    /* A rectangle with rounded corners, filled (`fill`), outlined (`stroke`) or both. */
    roundRect(x, top, w, h, r, { fill = null, stroke = null, lw = 0.6 } = {}) {
      r = Math.min(r, w / 2, h / 2);
      const k = 0.5523 * r,
        x2 = x + w,
        y1 = height - top,
        y2 = height - top - h;
      const path =
        `${n2(x + r)} ${n2(y1)} m ${n2(x2 - r)} ${n2(y1)} l ` +
        `${n2(x2 - r + k)} ${n2(y1)} ${n2(x2)} ${n2(y1 - r + k)} ${n2(x2)} ${n2(y1 - r)} c ${n2(x2)} ${n2(y2 + r)} l ` +
        `${n2(x2)} ${n2(y2 + r - k)} ${n2(x2 - r + k)} ${n2(y2)} ${n2(x2 - r)} ${n2(y2)} c ${n2(x + r)} ${n2(y2)} l ` +
        `${n2(x + r - k)} ${n2(y2)} ${n2(x)} ${n2(y2 + r - k)} ${n2(x)} ${n2(y2 + r)} c ${n2(x)} ${n2(y1 - r)} l ` +
        `${n2(x)} ${n2(y1 - r + k)} ${n2(x + r - k)} ${n2(y1)} ${n2(x + r)} ${n2(y1)} c h`;
      const paint = fill && stroke ? "B" : fill ? "f" : "S";
      ops.push(`${fill ? `${color(fill)} rg ` : ""}${stroke ? `${color(stroke)} RG ${n2(lw)} w ` : ""}${path} ${paint}${fill ? " 0 0 0 rg" : ""}`);
    },
    /* A circle centred at (cx, top), filled and/or outlined. */
    circle(cx, top, r, { fill = null, stroke = null, lw = 0.6 } = {}) {
      const k = 0.5523 * r,
        cy = height - top;
      const path =
        `${n2(cx + r)} ${n2(cy)} m ${n2(cx + r)} ${n2(cy + k)} ${n2(cx + k)} ${n2(cy + r)} ${n2(cx)} ${n2(cy + r)} c ` +
        `${n2(cx - k)} ${n2(cy + r)} ${n2(cx - r)} ${n2(cy + k)} ${n2(cx - r)} ${n2(cy)} c ` +
        `${n2(cx - r)} ${n2(cy - k)} ${n2(cx - k)} ${n2(cy - r)} ${n2(cx)} ${n2(cy - r)} c ` +
        `${n2(cx + k)} ${n2(cy - r)} ${n2(cx + r)} ${n2(cy - k)} ${n2(cx + r)} ${n2(cy)} c h`;
      const paint = fill && stroke ? "B" : fill ? "f" : "S";
      ops.push(`${fill ? `${color(fill)} rg ` : ""}${stroke ? `${color(stroke)} RG ${n2(lw)} w ` : ""}${path} ${paint}${fill ? " 0 0 0 rg" : ""}`);
    },
    /* A box with round ends (the logo's bars): a rectangle between two circles. */
    pill(x, top, w, h, rgb) {
      const r = h / 2,
        k = 0.5523 * r,
        cy = height - top - r;
      const circle = (cx) =>
        `${n2(cx + r)} ${n2(cy)} m ${n2(cx + r)} ${n2(cy + k)} ${n2(cx + k)} ${n2(cy + r)} ${n2(cx)} ${n2(cy + r)} c ` +
        `${n2(cx - k)} ${n2(cy + r)} ${n2(cx - r)} ${n2(cy + k)} ${n2(cx - r)} ${n2(cy)} c ` +
        `${n2(cx - r)} ${n2(cy - k)} ${n2(cx - k)} ${n2(cy - r)} ${n2(cx)} ${n2(cy - r)} c ` +
        `${n2(cx + k)} ${n2(cy - r)} ${n2(cx + r)} ${n2(cy - k)} ${n2(cx + r)} ${n2(cy)} c f`;
      ops.push(`${color(rgb)} rg ${circle(x + r)} ${circle(x + w - r)} ${n2(x + r)} ${n2(cy - r)} ${n2(Math.max(0, w - h))} ${n2(h)} re f 0 0 0 rg`);
    },
    bytes() {
      const objs = [];
      const add = (body) => objs.push(body) && objs.length;
      const catalog = add(""),
        tree = add(""),
        f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"),
        f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
      const kids = pages.map((p) => {
        const stream = p.join("\n");
        const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
        return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`);
      });
      objs[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
      objs[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
      let out = "%PDF-1.4\n";
      const offsets = objs.map((body, i) => {
        const at = out.length;
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
        return at;
      });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
      out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      // One byte per character: everything above is ASCII or a WinAnsi byte (esc).
      return Uint8Array.from(out, (c) => c.charCodeAt(0));
    },
  };
}
