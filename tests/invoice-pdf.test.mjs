import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { amountInWords, invoicePdf, longDate } from "../src/pages/collections/invoicePdf.js";
import { readCustomerDetails } from "../server/integrations/sap/bp-details.mjs";

/*
 * The invoice PDF in the business's layout (sample Invoice_FY_2026-_10000003.pdf, human
 * 2026-10-15), and the customer details it prints, from API_BUSINESS_PARTNER.
 */
const SAMPLE = {
  date: "2026-10-15",
  invoiceNo: "FY:26-27/10000003",
  currency: "INR",
  customer: { partner: "700000552", name: "ABFL Pvt Ltd", address: "Andheri", city: "Mumbai", state: "Maharashtra", postalCode: "400093", gstin: "26EHJSL5228D1ZY" },
  lines: [{ sanctionNo: "100427", disbursementNo: "160490", paymentHead: "Loan: Interest Due", dueDate: "2026-02-12", amount: 18684.93, rate: "" }],
};
const text = (bytes) => new TextDecoder("latin1").decode(bytes);
/* The strings a PDF shows, in order. */
const shown = (pdf) => [...text(pdf).matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\([\\()])/g, "$1"));
/* Where each string is: [string, font, size, x, y] (PDF points from the page's bottom left). */
const placed = (pdf) =>
  [...text(pdf).matchAll(/\/(F\d) ([\d.]+) Tf ([\d.]+) ([\d.]+) Td \((.*?)\) Tj/g)].map((m) => [m[5].replace(/\\([\\()])/g, "$1"), m[1], Number(m[2]), Number(m[3]), Number(m[4])]);

test("the amount in words, Indian grouping, as the sample", () => {
  assert.equal(amountInWords(18684.93), "Eighteen Thousand Six Hundred Eighty Four Rupees Ninety Three Paise");
  assert.equal(amountInWords(12345678.5), "One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Rupees Fifty Paise");
  assert.equal(amountInWords(100000), "One Lakh Rupees");
  assert.equal(amountInWords(0), "Zero Rupees");
  assert.equal(longDate("2026-10-15"), "15-10-2026");
});

test("the PDF: a valid file with the sample's sections, values and total", () => {
  const pdf = invoicePdf(SAMPLE);
  const t = text(pdf);
  assert.match(t, /^%PDF-1\.4\n/);
  assert.match(t, /%%EOF\n$/);
  // Every object where the cross-reference table says it is.
  const xref = Number(t.match(/startxref\n(\d+)\n/)[1]);
  assert.equal(t.slice(xref, xref + 4), "xref");
  const offsets = [...t.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.equal(t.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  const s = shown(pdf);
  for (const v of ["15-10-2026", "Template", "ABFL Pvt Ltd", "Invoice Report", "1. Customer Overview", "700000552", "26EHJSL5228D1ZY", "FY:26-27/10000003", "Andheri", "Mumbai, Maharashtra - 400093"])
    assert.ok(s.includes(v), v);
  for (const v of ["2. Details of Current Dues", "Sr No.", "Sanction No.", "Disb. No", "Payment Head", "Due Date", "Net Invoice Amount", "Int. Rate %", "100427", "160490", "12-02-2026", "Total  ="])
    assert.ok(s.includes(v), v);
  // The invoice amount and the total, twice each as the sample; the amount in words.
  assert.equal(s.filter((v) => v === "18,684.93").length, 3);
  assert.ok(s.includes("INR - Eighteen Thousand Six Hundred Eighty Four Rupees Ninety Three Paise"));
  assert.ok(s.includes("3. General Instructions for Payments"));
  assert.equal((t.match(/\/Type \/Page /g) || []).length, 1);
});

test("the PDF: the sample's page, and each text where the sample has it", () => {
  const pdf = invoicePdf({ ...SAMPLE, invoiceNo: "FY:2026-/10000003", customer: { ...SAMPLE.customer, state: "MAHARASHTRA" }, lines: [{ ...SAMPLE.lines[0], paymentHead: "" }] });
  // US Letter, as SAP's Adobe form.
  assert.match(text(pdf), /\/MediaBox \[0 0 612 792\]/);
  const at = placed(pdf);
  // Measured off Invoice_FY_2026-_10000003.pdf's page content (F1 Helvetica, F2 Helvetica-Bold).
  for (const [v, font, size, x, y] of [
    ["Date :", "F1", 9, 47.84, 762.67],
    ["15-10-2026", "F2", 9, 76.8, 762.67],
    ["Template", "F2", 11, 277.36, 755.58],
    ["ABFL Pvt Ltd", "F2", 11, 266.67, 737.58],
    ["Invoice Report", "F2", 12, 264.32, 718.8],
    ["1. Customer Overview", "F2", 10, 46.04, 677.39],
    ["Customer No.", "F1", 10, 47.83, 649.91],
    ["700000552", "F2", 10, 165.81, 649.91],
    ["Invoice Amount", "F1", 10, 308.83, 649.91],
    ["GST Number", "F1", 10, 47.83, 622.91],
    ["26EHJSL5228D1ZY", "F2", 10, 165.83, 622.91],
    ["Invoice No.", "F1", 10, 308.83, 622.86],
    ["FY:2026-/10000003", "F2", 10, 396.82, 622.86],
    ["Address", "F1", 10, 47.83, 595.89],
    ["Andheri", "F2", 10, 165.15, 595.89],
    ["City / State / Postal Code", "F1", 10, 47.83, 568.89],
    ["Mumbai, MAHARASHTRA - 400093", "F2", 10, 165.15, 568.89],
    ["2. Details of Current Dues", "F2", 10, 44.62, 532.19],
    ["Sr No.", "F2", 10, 45.48, 505.72],
    ["Sanction No.", "F2", 10, 79.65, 505.72],
    ["Disb. No", "F2", 10, 151.25, 505.72],
    ["Payment Head", "F2", 10, 227.73, 505.72],
    ["Due Date", "F2", 10, 343.98, 505.72],
    ["Net Invoice Amount", "F2", 10, 410.17, 505.72],
    ["Int. Rate %", "F2", 10, 512.22, 505.72],
    ["1", "F1", 10, 57.43, 480.13],
    ["100427", "F1", 10, 93.53, 480.13],
    ["160490", "F1", 10, 154.86, 480.13],
    ["12-02-2026", "F1", 10, 340.09, 480.13],
    ["Total  =", "F2", 10, 348.01, 452.71],
    ["Net Amount Due:", "F1", 10, 46.04, 425.01],
    // The sample's field starts at 122.74 with a space.
    ["INR - Eighteen Thousand Six Hundred Eighty Four Rupees Ninety Three Paise", "F2", 10, 125.52, 425.01],
    ["3. General Instructions for Payments", "F2", 10, 46.04, 393.29],
    ["1. Please verify the transactions, outstanding balance, interest and other amounts reflected in this statement and", "F1", 10, 44.62, 367.77],
    ["notify us promptly of any discrepancy.", "F1", 10, 44.62, 356.39],
    ["may be adjusted based on the actual payment/due date.", "F1", 10, 44.62, 322.24],
  ]) {
    const hit = at.find(([s, f, z, px, py]) => s === v && f === font && z === size && Math.abs(px - x) <= 0.1 && Math.abs(py - y) <= 0.1);
    assert.ok(hit, `${v} at ${x}, ${y}: ${JSON.stringify(at.filter(([s]) => s === v))}`);
  }
  // The invoice amount; the row's amount and the total, right-aligned in their cell.
  assert.deepEqual(
    at.filter(([s]) => s === "18,684.93").map(([, f, , x, y]) => [f, x, y]),
    [
      ["F2", 396.8, 649.9],
      ["F1", 460.13, 480.13],
      ["F1", 460.13, 452.71],
    ],
  );
});

test("the PDF: SAP's invoice number or a statement that there is none; long tables run onto more pages", () => {
  assert.ok(shown(invoicePdf({ ...SAMPLE, invoiceNo: "" })).includes("Not issued by SAP yet"));
  const many = invoicePdf({ ...SAMPLE, lines: Array.from({ length: 40 }, (_, i) => ({ ...SAMPLE.lines[0], amount: 1000 + i })) });
  const t = text(many);
  assert.ok((t.match(/\/Type \/Page /g) || []).length >= 2);
  // The table's header again on the next page, every row once, the total of them all.
  assert.ok(shown(many).filter((v) => v === "Net Invoice Amount").length >= 2);
  assert.ok(shown(many).includes("40"));
  assert.ok(shown(many).includes("40,780.00"));
  // A character the PDF's fonts lack is a "?", never a broken file.
  assert.ok(shown(invoicePdf({ ...SAMPLE, customer: { ...SAMPLE.customer, name: "ABFL ₹ Ltd" } })).includes("ABFL ? Ltd"));
});

test("the customer's details: name, first address, the IN3 GSTIN, the region's state name", async () => {
  const fake = await startFakeSap({
    sets: {
      "A_BusinessPartner('0700000552')": {
        status: 200,
        body: {
          d: {
            BusinessPartner: "700000552",
            BusinessPartnerFullName: "ABFL Pvt Ltd",
            to_BusinessPartnerAddress: {
              results: [
                {
                  HouseNumber: "101",
                  StreetName: "Andheri",
                  CityName: "Mumbai",
                  PostalCode: "400093",
                  Region: "13",
                  Country: "IN",
                  // The default email is the customer's, not merely the first.
                  to_EmailAddress: { results: [{ EmailAddress: "accounts@abfl.example", IsDefaultEmailAddress: false }, { EmailAddress: "treasury@abfl.example", IsDefaultEmailAddress: true }] },
                },
              ],
            },
            to_BusinessPartnerTax: { results: [{ BPTaxType: "IN2", BPTaxNumber: "AAAPL1234C" }, { BPTaxType: "IN3", BPTaxNumber: "27AAAPL1234C1Z5" }] },
          },
        },
      },
    },
  });
  try {
    const service = { ...fake.service, key: "bp-details-test" };
    assert.deepEqual(await readCustomerDetails(service, "700000552"), {
      partner: "700000552",
      name: "ABFL Pvt Ltd",
      address: "101, Andheri",
      city: "Mumbai",
      state: "Maharashtra",
      postalCode: "400093",
      country: "IN",
      gstin: "27AAAPL1234C1Z5",
      email: "treasury@abfl.example",
      externalId: "",
    });
    await assert.rejects(readCustomerDetails(service, "ABC"), (e) => e.status === 400);
  } finally {
    await fake.close();
  }
});
