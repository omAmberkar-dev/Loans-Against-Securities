import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { readSheet, sampleScheduleXlsx, scheduleFromSheet, sheetDate, xlsxOf, zipStored } from "../src/utils/xlsx.js";

/*
 * The User Defined schedule's spreadsheet (src/utils/xlsx.js; human, 2026-11-06), with no library:
 * .xlsx written stored, read stored or deflated (as Excel saves it), shared strings and Excel date
 * serials, CSV, and R004's header detection.
 */
const u16 = (b, o) => b[o] | (b[o + 1] << 8),
  u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const le = (n, s) => Array.from({ length: s }, (_, i) => (n >>> (8 * i)) & 0xff);
/* Repacks a stored zip with every part deflated (method 8), as Excel writes it. */
function deflateZip(b) {
  let eocd = b.length - 22;
  while (u32(b, eocd) !== 0x06054b50) eocd--;
  let at = u32(b, eocd + 16);
  const parts = [],
    central = [];
  let off = 0;
  for (let n = 0, count = u16(b, eocd + 10); n < count; n++) {
    const crc = u32(b, at + 16),
      size = u32(b, at + 24),
      nl = u16(b, at + 28),
      skip = nl + u16(b, at + 30) + u16(b, at + 32),
      loc = u32(b, at + 42);
    const name = b.subarray(at + 46, at + 46 + nl);
    const start = loc + 30 + u16(b, loc + 26) + u16(b, loc + 28);
    const comp = zlib.deflateRawSync(b.subarray(start, start + size));
    const common = [...le(20, 2), ...le(0, 2), ...le(8, 2), ...le(0, 4), ...le(crc, 4), ...le(comp.length, 4), ...le(size, 4), ...le(nl, 2), ...le(0, 2)];
    const local = Uint8Array.from([...le(0x04034b50, 4), ...common, ...name]);
    central.push(Uint8Array.from([...le(0x02014b50, 4), ...le(20, 2), ...common, ...le(0, 10), ...le(off, 4), ...name]));
    parts.push(local, comp);
    off += local.length + comp.length;
    at += 46 + skip;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = Uint8Array.from([...le(0x06054b50, 4), ...le(0, 4), ...le(central.length, 2), ...le(central.length, 2), ...le(size, 4), ...le(off, 4), ...le(0, 2)]);
  return Buffer.concat([...parts, ...central, end].map((x) => Buffer.from(x)));
}
const fileOf = (name, bytes) => ({ name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });
const ROWS = [
  ["Due Date (dd-mm-yyyy)", "Principal Amount"],
  ["31-03-2027", "1,00,000"],
  ["2027-12-31", "200000.50"],
];
const EXPECTED = { entries: [{ dueDate: "2027-03-31", principal: "100000" }, { dueDate: "2027-12-31", principal: "200000.50" }], unreadable: 0 };

test("an .xlsx written here reads back, stored and deflated as Excel saves it", async () => {
  const stored = xlsxOf(ROWS);
  assert.deepEqual(scheduleFromSheet(await readSheet(fileOf("s.xlsx", stored))), EXPECTED);
  assert.deepEqual(scheduleFromSheet(await readSheet(fileOf("s.xlsx", deflateZip(stored)))), EXPECTED);
});

test("shared strings, numeric date serials and columns found by their header", async () => {
  const XML = '<?xml version="1.0" encoding="UTF-8"?>';
  // Excel's own way: text through sharedStrings, dates as serial numbers; amount column first.
  const sheet = `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
    `<row r="2"><c r="A2"><v>75000</v></c><c r="B2"><v>46477</v></c></row>` +
    `<row r="3"/>` +
    `<row r="4"><c r="A4"><v>225000</v></c><c r="B4" t="s"><v>2</v></c></row>` +
    `</sheetData></worksheet>`;
  const shared = `${XML}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">` +
    `<si><t>Principal Amount</t></si><si><r><t>Due </t></r><r><t>Date</t></r></si><si><t>31/12/2027</t></si></sst>`;
  const bytes = deflateZip(zipStored({ "xl/worksheets/sheet1.xml": sheet, "xl/sharedStrings.xml": shared }));
  assert.deepEqual(scheduleFromSheet(await readSheet(fileOf("excel.xlsx", bytes))), {
    entries: [{ dueDate: "2027-03-31", principal: "75000" }, { dueDate: "2027-12-31", principal: "225000" }],
    unreadable: 0,
  });
});

test("CSV, a sheet without headers (A = date, B = amount), and dates it cannot read", async () => {
  const csv = Buffer.from('﻿31-03-2027,"1,00,000"\n\n2027-12-31,200000\n');
  assert.deepEqual(scheduleFromSheet(await readSheet(fileOf("s.csv", csv))), {
    entries: [{ dueDate: "2027-03-31", principal: "100000" }, { dueDate: "2027-12-31", principal: "200000" }],
    unreadable: 0,
  });
  const odd = scheduleFromSheet([[{ value: "March 2027", numeric: false }, { value: "5", numeric: false }]]);
  assert.deepEqual(odd, { entries: [{ dueDate: "", principal: "5", dueDateText: "March 2027" }], unreadable: 1 });
  assert.equal(sheetDate({ value: "46387", numeric: true }), "2026-12-31");
  assert.equal(sheetDate({ value: "46387", numeric: false }), "");
  assert.equal(sheetDate({ value: "1/2/2027" }), "2027-02-01");
  await assert.rejects(readSheet(fileOf("s.pdf", Buffer.from("%PDF-1.7"))), /Upload an Excel \(\.xlsx\) or CSV file/);
});

test("the sample is a valid workbook with R004's two headers and nothing else", async () => {
  const bytes = sampleScheduleXlsx();
  assert.equal(u32(bytes, 0), 0x04034b50);
  const rows = await readSheet(fileOf("Repayment_Schedule_Sample_Format.xlsx", bytes));
  assert.deepEqual(rows.map((r) => r.map((c) => c.value)), [["Due Date (dd-mm-yyyy)", "Principal Amount"]]);
  assert.deepEqual(scheduleFromSheet(rows), { entries: [], unreadable: 0 });
});
