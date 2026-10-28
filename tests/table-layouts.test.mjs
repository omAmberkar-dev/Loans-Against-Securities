import test from "node:test";
import assert from "node:assert/strict";
import {
  additive,
  amountText,
  groupRows,
  isAmount,
  layoutColumns,
  normalizeLayout,
  readLayouts,
  saveLayout,
  sortRows,
  storageKey,
  totalText,
} from "../src/tables/layout.js";
import { csvText } from "../src/utils/export.js";

const cols = [
  { key: "id", label: "Reference" },
  { key: "customer", label: "Customer" },
  { key: "currency", label: "Currency" },
  { key: "amount", label: "Amount (₹)" },
  { key: "rate", label: "Interest rate", numeric: true },
  { key: "price", label: "Price / NAV (₹)" },
  { key: "action", label: "Action" },
];
const memory = () => {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
  };
};

test("layouts validate columns and sort rules, retain workflow actions and preserve amount metadata after renaming", () => {
  const l = normalizeLayout(
    {
      columns: ["missing", "amount", "amount"],
      headers: { amount: "Exposure", customer: "\u0000Client" },
      sort: [
        null,
        { col: "missing" },
        { col: "amount", desc: true },
        { col: "amount" },
      ],
      subtotals: ["amount", "rate", "action", "currency"],
      unit: "unknown",
    },
    cols,
  );
  assert.deepEqual(l.columns, ["amount", "action"]);
  assert.deepEqual(l.sort, [{ col: "amount", desc: true }]);
  assert.deepEqual(l.subtotals, ["currency"]);
  assert.equal(l.unit, "actual");
  assert.equal(l.headers.customer, "Client");
  const shown = layoutColumns(cols, l);
  assert.equal(shown[0].label, "Exposure");
  assert.equal(additive(shown[0]), true);
  assert.equal(isAmount(cols.find((c) => c.key === "price")), false);
  assert.ok(normalizeLayout({ columns: [] }, cols).columns.length);
});

test("saved layouts replace names without case sensitivity, keep one default and never store records", () => {
  const storage = memory(),
    layout = normalizeLayout(null, cols);
  let saved = saveLayout(storage, "one", [], {
    name: "Finance",
    description: "My columns",
    isDefault: true,
    layout,
  });
  saved = saveLayout(storage, "one", saved, {
    name: "Review",
    isDefault: true,
    layout,
  });
  saved = saveLayout(storage, "one", saved, {
    name: "finance",
    isDefault: false,
    layout: { ...layout, columns: ["id", "amount"] },
  });
  assert.equal(saved.length, 2);
  assert.equal(saved.filter((x) => x.isDefault).length, 1);
  assert.equal(saved.find((x) => x.isDefault).name, "Review");
  assert.deepEqual(readLayouts(storage, "one"), saved);
  assert.deepEqual(readLayouts(storage, "different table"), []);
  assert.throws(
    () => saveLayout(storage, "one", saved, { name: "Standard", layout }),
    /other than Standard/,
  );
  assert.throws(
    () =>
      saveLayout(
        {
          setItem: () => {
            throw Error("quota");
          },
        },
        "one",
        [],
        { name: "Finance", layout },
      ),
    /quota/,
  );
  storage.setItem(storageKey("one"), "not JSON");
  assert.throws(() => readLayouts(storage, "one"));
});

test("sort and nested subtotal groups operate on the full set, with nulls last and currencies kept separate", () => {
  const rows = [
    { id: "A10", customer: "B", currency: "USD", amount: 20 },
    { id: "A2", customer: "A", currency: "INR", amount: 100 },
    { id: "A1", customer: "A", currency: "INR", amount: -10 },
    { id: "A0", customer: null, currency: "USD", amount: 5 },
  ];
  const layout = normalizeLayout(
    { sort: [{ col: "id", desc: true }], subtotals: ["customer", "currency"] },
    cols,
  );
  const sorted = sortRows(rows, cols, layout);
  assert.deepEqual(
    sorted.map((r) => r.id),
    ["A2", "A1", "A10", "A0"],
  );
  const groups = groupRows(sorted, cols, layout.subtotals);
  assert.equal(groups[0].children[0].rows.length, 2);
  assert.equal(totalText(cols[3], rows), "INR 90.00 · USD 25.00");
  assert.equal(
    totalText(cols[3], [
      { amount: "1,000.50" },
      { amount: null },
      { amount: "bad" },
      { amount: 500 },
    ]),
    "1,500.50",
  );
  assert.equal(amountText(cols[3], 150000, "lakhs"), "1.50");
  assert.equal(amountText({ label: "Amount (Cr)" }, 1e7), "1.00");
  assert.equal(
    totalText({ key: "amount", export: (r) => r.amount / 100 }, [
      { amount: 12500 },
    ]),
    "125.00",
  );
});

test("CSV uses displayed order and custom labels, escapes formula input and quotes", () => {
  const text = csvText(
    [
      { key: "b", label: "Renamed" },
      { key: "a", label: "Reference" },
    ],
    [
      { a: "=SUM(A1)", b: 'A, "B"' },
      { a: "Filtered total", b: 125 },
    ],
  );
  assert.equal(
    text,
    '"Renamed","Reference"\r\n"A, ""B""","\'=SUM(A1)"\r\n"125","Filtered total"',
  );
});

test("date exporters do not change chronological sorting; formatted amount strings sort numerically", () => {
  const columns = [
    {
      key: "date",
      label: "Due date",
      export: (r) => r.date.split("-").reverse().join("-"),
    },
    { key: "amount", label: "Amount (₹)" },
  ];
  const rows = [
    { date: "2026-11-01", amount: "1,000" },
    { date: "2026-10-30", amount: "900" },
    { date: "2027-01-01", amount: "20,000" },
  ];
  assert.deepEqual(
    sortRows(
      rows,
      columns,
      normalizeLayout({ sort: [{ col: "date" }] }, columns),
    ).map((r) => r.date),
    ["2026-10-30", "2026-11-01", "2027-01-01"],
  );
  assert.deepEqual(
    sortRows(
      rows,
      columns,
      normalizeLayout({ sort: [{ col: "amount" }] }, columns),
    ).map((r) => r.amount),
    ["900", "1,000", "20,000"],
  );
});
