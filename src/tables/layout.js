// Layouts contain presentation preferences only. Business records never enter storage.
export const UNITS = [
  { id: "actual", label: "Actual", divisor: 1 },
  { id: "thousands", label: "Thousands", divisor: 1e3 },
  { id: "lakhs", label: "Lakhs", divisor: 1e5 },
  { id: "crores", label: "Crores", divisor: 1e7 },
  { id: "millions", label: "Millions", divisor: 1e6 },
];
export const columnValue = (c, r) =>
  c.value ? c.value(r) : c.export ? c.export(r) : r[c.key];
const sortValue = (c, r) => {
  if (c.sortValue) return c.sortValue(r);
  const raw = r[c.key];
  // Exporters format ISO dates for display; dates still sort chronologically.
  if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw))
    return raw;
  const value = columnValue(c, r);
  if ((c.numeric || isAmount(c)) && value != null && value !== "") {
    const n = Number(String(value).replaceAll(",", ""));
    if (Number.isFinite(n)) return n;
  }
  return value;
};
export const isAmount = (c) =>
  c.amount ??
  (c.total === true ||
    (/₹|\b(amount|amt|principal|outstanding|utilised|available|shortfall|proceeds|charges|gst|realized|realised)\b/i.test(
      c.label,
    ) &&
      !/price|NAV|nominal|unit value|collateral value.*\*/i.test(c.label)));
export const additive = (c) =>
  c.total ??
  (isAmount(c) && !/price|NAV|nominal|unitValue/i.test(`${c.label} ${c.key}`));
export const required = (c) =>
  c.required || /^(select|action|editAction)$/.test(c.key);
const clean = (s, max) =>
  String(s ?? "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim()
    .slice(0, max);
export function normalizeLayout(input, cols, defaults = {}) {
  const known = new Map(cols.map((c) => [c.key, c]));
  const unique = (a) =>
    [...new Set(Array.isArray(a) ? a : [])].filter((k) => known.has(k));
  let columns = unique(
    input?.columns ?? defaults.columns ?? cols.map((c) => c.key),
  );
  for (const c of cols.filter(required))
    if (!columns.includes(c.key)) columns.push(c.key);
  if (!columns.length && cols.length) columns = [cols[0].key];
  const headers = {};
  for (const c of cols) {
    const label = clean(input?.headers?.[c.key], 60);
    if (label && label !== c.label) headers[c.key] = label;
  }
  const sort = [];
  for (const s of Array.isArray(input?.sort)
    ? input.sort
    : defaults.sort || []) {
    if (!s || typeof s !== "object") continue;
    if (
      known.has(s.col) &&
      !required(known.get(s.col)) &&
      !sort.some((x) => x.col === s.col)
    )
      sort.push({ col: s.col, desc: !!s.desc });
    if (sort.length === 5) break;
  }
  return {
    version: 1,
    columns,
    headers,
    sort,
    subtotals: unique(input?.subtotals)
      .filter(
        (k) =>
          !isAmount(known.get(k)) &&
          !known.get(k).numeric &&
          !required(known.get(k)),
      )
      .slice(0, 3),
    collapsed: !!input?.collapsed,
    unit: UNITS.some((u) => u.id === input?.unit) ? input.unit : "actual",
    density: input?.density === "comfortable" ? "comfortable" : "compact",
  };
}
/* The column a table lists its latest first by, when nobody has chosen a sort (human, 2026-11-25: "all the tables by default
   show the latest first"): a date column, the creation date first, then the request, decision and change dates, then any
   other date. Null when the table has no date column. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const RECENT_FIRST = [/creat/i, /request|raise|submit|receiv|post|propos|approv|decid|chang|updat/i, /./];
export function recentColumnKey(cols, rows) {
  const dated = cols.filter((c) => !c.noRecent && rows.some((r) => { const v = sortValue(c, r); return typeof v === "string" && ISO_DATE.test(v); }));
  for (const rank of RECENT_FIRST) {
    const hit = dated.find((c) => rank.test(c.key));
    if (hit) return hit.key;
  }
  return null;
}
export function sortRows(rows, cols, layout) {
  const byKey = new Map(cols.map((c) => [c.key, c]));
  const rules = [
    ...layout.subtotals.map(
      (col) => layout.sort.find((s) => s.col === col) || { col, desc: false },
    ),
    ...layout.sort.filter((s) => !layout.subtotals.includes(s.col)),
  ];
  if (!rules.length) return rows;
  return [...rows].sort((a, b) => {
    for (const s of rules) {
      const c = byKey.get(s.col);
      if (!c) continue;
      const x = sortValue(c, a),
        y = sortValue(c, b);
      const empty = (v) => v == null || v === "";
      if (empty(x) || empty(y)) {
        if (empty(x) !== empty(y)) return empty(x) ? 1 : -1;
        continue;
      }
      const diff =
        typeof x === "number" && typeof y === "number"
          ? x - y
          : String(x).localeCompare(String(y), "en", { numeric: true });
      if (diff) return diff * (s.desc ? -1 : 1);
    }
    return 0;
  });
}
export function groupRows(rows, cols, keys, depth = 0, path = []) {
  if (depth >= keys.length) return rows.map((row) => ({ row }));
  const c = cols.find((c) => c.key === keys[depth]);
  const groups = new Map();
  for (const row of rows) {
    const value = String(columnValue(c, row) ?? "");
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return [...groups].map(([value, records]) => ({
    key: JSON.stringify([...path, value]),
    col: c.key,
    value,
    rows: records,
    depth,
    children: groupRows(records, cols, keys, depth + 1, [...path, value]),
  }));
}
export function totalValues(c, rows) {
  const result = new Map();
  for (const r of rows) {
    const v = columnValue(c, r);
    if (v == null || v === "" || typeof v === "boolean") continue;
    const n = typeof v === "number" ? v : Number(String(v).replaceAll(",", ""));
    if (!Number.isFinite(n)) continue;
    const currency = String(
      (typeof c.currency === "function"
        ? c.currency(r)
        : (r[c.currency] ?? r.currency ?? r.Currency ?? r.curr)) || "INR",
    ).toUpperCase();
    result.set(currency, (result.get(currency) || 0) + n);
  }
  return [...result].sort(([a], [b]) => a.localeCompare(b));
}
const number = (n) =>
  new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
export function amountNumber(c, value, unit = "actual") {
  const divisor = UNITS.find((u) => u.id === unit)?.divisor || 1;
  // A screen's existing Actual/Crores switch also controls its default totals.
  const screenDivisor =
    unit === "actual" && /\(.*\bCr(?:ores)?\b.*\)/i.test(c.label) ? 1e7 : 1;
  return Number(value) / divisor / screenDivisor;
}
/* A zero reads blank (human, 2026-11-03), as utils/format.js money and num do. */
export function amountText(c, value, unit = "actual") {
  const n = amountNumber(c, value, unit);
  return Math.round(n * 100) === 0 ? "" : number(n);
}
export function totalText(c, rows, unit = "actual") {
  const totals = totalValues(c, rows);
  const explicitCurrency =
    !!c.currency ||
    rows.some((r) => r.currency || r.Currency || r.curr) ||
    totals.length > 1;
  // Every total zero: blank, not "0.00"; no figure at all: "—". Several currencies are all
  // shown, a zero one too, so no currency is hidden from the mix.
  if (totals.length && totals.every(([, value]) => Math.round(value * 100) === 0)) return "";
  return totals.length
    ? totals
        .map(
          ([currency, value]) =>
            // No "INR" beside an INR total (human, 2026-11-04); another currency, or a mix, is named.
            `${explicitCurrency && (totals.length > 1 || currency !== "INR") ? currency + " " : ""}${amountText(c, value, unit) || number(amountNumber(c, value, unit))}`,
        )
        .join(" · ")
    : "—";
}
export function layoutColumns(cols, layout) {
  return layout.columns
    .map((k) => cols.find((c) => c.key === k))
    .filter(Boolean)
    .map((c) => ({
      ...c,
      numeric: c.numeric ?? (isAmount(c) || /₹/.test(c.label)),
      amount: isAmount(c),
      total: additive(c),
      label: layout.headers[c.key] || c.label,
    }));
}
export const storageKey = (id) => `las-table-layouts-v1:${id}`;
export function readLayouts(storage, id) {
  const raw = storage.getItem(storageKey(id));
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (
    !Array.isArray(parsed) ||
    parsed.some(
      (x) =>
        !x || typeof x.name !== "string" || !Array.isArray(x.layout?.columns),
    )
  )
    throw Error(
      "Saved layouts could not be read. Browser storage contains an invalid layout.",
    );
  return parsed.slice(0, 100);
}
export function saveLayout(storage, id, layouts, entry) {
  const name = clean(entry.name, 40);
  if (!name) throw Error("Enter a layout name.");
  if (name.toLowerCase() === "standard")
    throw Error("Choose a name other than Standard.");
  const old = layouts.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!old && layouts.length >= 100)
    throw Error("Delete a saved layout before adding another (maximum 100).");
  const next = layouts
    .filter((x) => x !== old)
    .map((x) => (entry.isDefault ? { ...x, isDefault: false } : x));
  next.push({
    name,
    description: clean(entry.description, 60),
    isDefault: !!entry.isDefault,
    layout: entry.layout,
    changedOn: new Date().toISOString(),
  });
  storage.setItem(storageKey(id), JSON.stringify(next));
  return next;
}
