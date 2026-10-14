/*
 * The Invoice Report on the checker's Invoicing page (InvoicingPage.jsx; human,
 * 2026-10-13): a read-only, consolidated list of the invoices in LAS, with the selection
 * criteria Company Code, Due Date range and Customer. Checker only (the sidebar shows
 * the page to checkers); the maker's screens are unchanged. Nothing here creates, changes or decides
 * anything: a row opens the existing invoice detail, and the table's own Export writes
 * the filtered rows as CSV.
 *
 * Data: the workspace snapshot (GET /api/state), read afresh when the tab opens. No SAP
 * invoice service exists (interest invoices are LAS's own, ledger.mjs issueInvoice; a
 * bounce charge is one too, collections.mjs presentationResult), so every value is a
 * persisted LAS field:
 *   invoice      id (Invoice No.), date (Invoice Date), due (Due Date), amount (Due
 *                Amount), balance (Outstanding), status, kind (Flow Type: "Bounce
 *                charge", else Interest), reference (a bounce charge's presentation)
 *   application  the invoice's proposalId: companyCode, partner / partnerDesc (SAP
 *                customer number and name; the LAS customer's code and name before the
 *                SAP link), sanctionNo, sanctionName, currency, interestCalc
 * Not held by LAS, so not shown: From / To Date, Number of Days, Base Days, Base Amount,
 * CGST / SGST / IGST, Document Number, and a Disbursement Number (one interest invoice
 * bills all of a facility's loans together).
 */
import React, { useEffect, useState } from "react";
import { getBusinessPartners, getCompanyCodes } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import { useFresh } from "./CheckerAllocationsTab.jsx";
import { ALL, EMPTY, filterInvoiceReport, invoiceReportRows } from "./invoiceReport.js";
import { companyOptions } from "./receiptOptions.js";
import { CompanyCode } from "../../components/SapName.jsx";
import "./collections.css";

const dash = (v) => v || "—";

export function InvoiceReportTab() {
  const { data, setModal } = useWorkspace();
  const { gate, refreshButton } = useFresh("Invoice report", "invoices");
  const [f, setF] = useState(EMPTY);
  /* The dropdowns read the same lists as Create Receipt (human, 2026-10-13):
     /api/sap/company-codes (companyCodeSet) and /api/sap/business-partners
     (businessPartnerSet). No fallback list: if SAP cannot answer, the field says so and
     the report stays unfiltered by it. */
  const [lookups, setLookups] = useState({ loading: true });
  function loadLookups() {
    setLookups({ loading: true });
    let live = true;
    Promise.all([getCompanyCodes(), getBusinessPartners()]).then(
      ([companies, partners]) => live && setLookups({ companies: companies.records || [], partners: partners.records || [] }),
      (e) => live && setLookups({ error: e.message || "The company codes and customers could not be loaded." }),
    );
    return () => {
      live = false;
    };
  }
  useEffect(loadLookups, []);
  if (gate) return gate;

  const all = invoiceReportRows(data);
  const companies = [{ value: ALL, label: "All company codes" }, ...companyOptions(lookups.companies)];
  // A business partner's number is the customer number the invoices carry (SAP's).
  const customers = [
    { value: ALL, label: "All customers" },
    ...(lookups.partners || []).map((p) => ({ value: p.partner, label: p.name ? `${p.partner} – ${p.name}` : p.partner })),
  ];
  const lookupHint = lookups.loading ? "Loading…" : lookups.error ? "Not available" : undefined;

  const badRange = f.dueFrom && f.dueTo && f.dueFrom > f.dueTo;
  const rows = badRange ? [] : filterInvoiceReport(all, f);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const filtered = JSON.stringify(f) !== JSON.stringify(EMPTY);
  const amount = (key, label) => ({ key, label, numeric: true, render: (r) => num(r[key]), export: (r) => r[key] });

  return (
    <>
      <Panel className="rc-card" title="Selection criteria" action={refreshButton}>
        <div className="rc-criteria">
          <label className="field">
            <span>Company code</span>
            <Combo label="Company code" options={companies} value={f.companyCode} onChange={set("companyCode")} disabled={!lookups.companies} placeholder={lookupHint} />
          </label>
          <label className="field">
            <span>Due date from</span>
            <input aria-label="Due date from" type="date" value={f.dueFrom} max={f.dueTo || undefined} onChange={(e) => set("dueFrom")(e.target.value)} aria-invalid={!!badRange} />
          </label>
          <label className="field">
            <span>Due date to</span>
            <input aria-label="Due date to" type="date" value={f.dueTo} min={f.dueFrom || undefined} onChange={(e) => set("dueTo")(e.target.value)} aria-invalid={!!badRange} />
          </label>
          <label className="field">
            <span>Customer</span>
            <Combo label="Customer" options={customers} value={f.customer} onChange={set("customer")} disabled={!lookups.partners} placeholder={lookupHint} />
          </label>
          <div className="rc-criteria-actions">
            <Button type="button" secondary onClick={() => setF(EMPTY)} disabled={!filtered}>
              Clear Data
            </Button>
          </div>
        </div>
        {lookups.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            Company codes and customers could not be loaded: {lookups.error}{" "}
            <button type="button" className="text-button" onClick={loadLookups}>
              Retry
            </button>
          </p>
        )}
        {badRange && (
          <p className="rc-err rc-criteria-note" role="alert">
            The due date "from" is later than the "to" date.
          </p>
        )}
      </Panel>

      <Panel className="rc-card" title="Invoice report" subtitle="Invoices in LAS matching the selection criteria; read-only. Export downloads these rows as CSV">
        <Table
          cols={[
            { key: "id", label: "Invoice No." },
            { key: "date", label: "Invoice Date", render: (r) => date(r.date), export: (r) => date(r.date) },
            { key: "flowType", label: "Flow Type", render: (r) => (r.reference ? <>{r.flowType}<span className="rc-sub">{r.reference}</span></> : r.flowType), export: (r) => r.flowType },
            { key: "companyCode", label: "Company Code", render: (r) => <CompanyCode code={r.companyCode} /> },
            {
              key: "customerName",
              label: "Customer",
              render: (r) => (
                <>
                  <span className="rc-clip" title={r.customerName}>
                    {dash(r.customerName)}
                  </span>
                  <span className="rc-sub">{dash(r.customerNo)}</span>
                </>
              ),
              export: (r) => `${r.customerNo} ${r.customerName}`.trim(),
            },
            {
              key: "sanctionNo",
              label: "Sanction",
              render: (r) => (
                <>
                  {dash(r.sanctionNo)}
                  {r.sanctionName && (
                    <span className="rc-sub" title={r.sanctionName}>
                      {r.sanctionName}
                    </span>
                  )}
                </>
              ),
              export: (r) => `${r.sanctionNo} ${r.sanctionName}`.trim(),
            },
            { key: "due", label: "Due Date", render: (r) => date(r.due), export: (r) => date(r.due) },
            amount("amount", "Due Amount"),
            amount("balance", "Outstanding"),
            { key: "currency", label: "Currency" },
            { key: "interestCalc", label: "Interest Calc.", render: (r) => dash(r.interestCalc) },
            { key: "status", label: "Status", render: (r) => <Badge>{r.status}</Badge> },
          ]}
          rows={rows}
          name="Invoice report"
          filterColumns={["flowType", "status"]}
          onRow={(r) => setModal({ type: "invoice", id: r.id })}
        />
        {rows.length === 0 && (
          <p className="panel-note rc-empty-note">
            {all.length === 0 ? "No invoices in LAS yet." : "No invoices match the selection criteria."}
          </p>
        )}
      </Panel>
    </>
  );
}
