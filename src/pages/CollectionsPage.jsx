/*
 * Collections & invoicing: receipts, invoices, mandates and servicing requests.
 */
import React from "react";
import {
  ArrowRight,
  FileText,
  Plus,
  RefreshCw,
  WalletCards,
} from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { nf } from "../forms/fields.js";
import { date, day, num } from "../utils/format.js";
export function CollectionsPage() {
  const {
    checker,
    customer,
    customerCodeOf,
    customerName,
    data,
    facilityOptions,
    form,
    kycDone,
    maker,
    options,
    receipt,
    requestCols,
    run,
    setModal,
    tab,
    tabs,
  } = useWorkspace();
  return (
    <>
      {tabs([
        ["receipts", "Receipts & allocation"],
        ["invoices", "Interest invoices"],
        ["mandates", "Mandates & auto-debit"],
        ["servicing", "Loan servicing"],
      ])}
      {(tab || "receipts") === "receipts" ? (
        <Panel
          title="Receipt register"
          subtitle={`${data.settings.allocation} allocation · interest dues first, then principal`}
          action={
            maker && (
              <Button onClick={() => receipt()}>
                <Plus size={16} />
                Record receipt
              </Button>
            )
          }
        >
          <Table
            cols={[
              { key: "id", label: "Receipt" },
              {
                key: "proposalId",
                label: "Customer",
                render: (r) => (
                  <>
                    {customerName(r.proposalId)}
                    <small>{r.proposalId}</small>
                  </>
                ),
              },
              { key: "customerCode", label: "Customer code" },
              {
                key: "amount",
                label: "Cash received (₹)",
                render: (r) => num(r.amount),
              },
              { key: "tds", label: "TDS (₹)", render: (r) => num(r.tds) },
              {
                key: "allocated",
                label: "Allocated (₹)",
                render: (r) => num(r.allocated),
              },
              {
                key: "unallocated",
                label: "Unallocated (₹)",
                render: (r) => num(r.unallocated),
              },
              {
                key: "date",
                label: "Received",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              { key: "reference", label: "Bank reference" },
              {
                key: "status",
                label: "Status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.receipts.map((r) => ({
              ...r,
              customerCode: customerCodeOf(r.proposalId),
              allocated: (r.allocations || []).reduce(
                (a, x) => a + x.amount,
                0,
              ),
            }))}
            name="Receipts"
            onRow={(r) => setModal({ type: "receipt", id: r.id })}
          />
        </Panel>
      ) : tab === "invoices" ? (
        <Panel
          title="Interest invoices"
          subtitle="Consolidated interest across all tranches of a facility"
          action={
            maker && (
              <Button
                onClick={() =>
                  form("Generate interest invoice", "invoice", [
                    nf("proposalId", "Facility", {
                      options: facilityOptions,
                    }),
                  ])
                }
              >
                <Plus size={16} />
                Generate invoice
              </Button>
            )
          }
        >
          <Table
            cols={[
              { key: "id", label: "Invoice" },
              {
                key: "proposalId",
                label: "Customer",
                render: (r) => customerName(r.proposalId),
              },
              { key: "customerCode", label: "Customer code" },
              { key: "kind", label: "Type" },
              {
                key: "date",
                label: "Invoice date",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              {
                key: "due",
                label: "Due date",
                render: (r) => (
                  <span
                    className={
                      r.balance > 0 && r.due < day() ? "danger-text" : ""
                    }
                  >
                    {date(r.due)}
                  </span>
                ),
              },
              {
                key: "amount",
                label: "Invoiced (₹)",
                render: (r) => num(r.amount),
              },
              {
                key: "balance",
                label: "Balance due (₹)",
                render: (r) => num(r.balance),
              },
              {
                key: "status",
                label: "Status",
                render: (r) => <Badge>{r.status}</Badge>,
              },
            ]}
            rows={data.invoices.map((i) => ({
              ...i,
              customerCode: customerCodeOf(i.proposalId),
              kind: i.kind || "Interest",
            }))}
            name="Invoices"
            onRow={(r) => setModal({ type: "invoice", id: r.id })}
          />
        </Panel>
      ) : tab === "mandates" ? (
        <>
          <Panel
            title="e-NACH mandates"
            subtitle="An active mandate lets end-of-day collect billed interest without a further instruction"
            action={
              maker && (
                <Button
                  onClick={() =>
                    form("Register an e-NACH mandate", "mandateRegister", [
                      nf("customerId", "Customer", {
                        options: options(
                          data.customers.filter(
                            (c) =>
                              kycDone(c.status) &&
                              !data.mandates.some(
                                (m) =>
                                  m.customerId === c.id &&
                                  ["Pending", "Active"].includes(m.status),
                              ),
                          ),
                        ),
                      }),
                      nf("bank", "Sponsor bank"),
                      nf("accountLast4", "Account (last 4 digits)"),
                      nf("maxAmount", "Per-debit ceiling (₹)", {
                        type: "number",
                        min: 1,
                      }),
                    ])
                  }
                >
                  <Plus size={16} />
                  Register mandate
                </Button>
              )
            }
          >
            <Table
              cols={[
                { key: "id", label: "Mandate" },
                {
                  key: "customerId",
                  label: "Customer",
                  render: (r) => customer(r.customerId)?.name,
                },
                { key: "customerCode", label: "Customer code" },
                { key: "umrn", label: "UMRN" },
                { key: "bank", label: "Sponsor bank" },
                {
                  key: "accountLast4",
                  label: "Account",
                  render: (r) => "•••• " + r.accountLast4,
                },
                {
                  key: "maxAmount",
                  label: "Per-debit ceiling (₹)",
                  render: (r) => num(r.maxAmount),
                },
                {
                  key: "createdAt",
                  label: "Registered",
                  render: (r) => date(r.createdAt),
                  export: (r) => date(r.createdAt),
                },
                {
                  key: "approvedBy",
                  label: "Activated by",
                  render: (r) => r.approvedBy || "—",
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
                {
                  key: "action",
                  label: "",
                  render: (r) =>
                    checker &&
                    r.status === "Pending" && (
                      <button
                        className="text-button"
                        onClick={() => run("mandateApprove", { id: r.id })}
                      >
                        Activate
                      </button>
                    ),
                },
              ]}
              rows={data.mandates.map((m) => ({
                ...m,
                customerCode: customer(m.customerId)?.customerCode || "—",
              }))}
              name="Mandates"
            />
            <p className="panel-note">
              A mandate is registered by a maker and activated by a checker,
              because an active mandate authorises money to leave a customer
              account without a further decision.
            </p>
          </Panel>
          <Panel
            title="Presentations"
            subtitle="Raised by end-of-day against due invoices; the sponsor bank answers overnight"
          >
            <Table
              cols={[
                { key: "id", label: "Presentation" },
                {
                  key: "proposalId",
                  label: "Customer",
                  render: (r) => customerName(r.proposalId),
                },
                { key: "customerCode", label: "Customer code" },
                { key: "invoiceId", label: "Invoice" },
                { key: "umrn", label: "UMRN" },
                {
                  key: "amount",
                  label: "Amount (₹)",
                  render: (r) => num(r.amount),
                },
                { key: "presentedOn", label: "Presented" },
                {
                  key: "settledOn",
                  label: "Answered",
                  render: (r) => r.settledOn || "—",
                },
                {
                  key: "status",
                  label: "Outcome",
                  render: (r) => <Badge>{r.status}</Badge>,
                },
                {
                  key: "reason",
                  label: "Return reason",
                  render: (r) => r.reason || "—",
                },
                {
                  key: "action",
                  label: "",
                  render: (r) =>
                    checker &&
                    r.status === "Presented" && (
                      <button
                        className="text-button"
                        onClick={() =>
                          form(
                            "Record presentation outcome",
                            "presentationResult",
                            [
                              nf("outcome", "Outcome", {
                                options: ["Successful", "Bounced"],
                                default: "Successful",
                              }),
                              nf("reason", "Return reason", {
                                required: false,
                                hint: "Required when the presentation is returned unpaid.",
                              }),
                            ],
                            {},
                            { id: r.id },
                          )
                        }
                      >
                        Record outcome
                      </button>
                    ),
                },
              ]}
              rows={data.presentations.map((p) => ({
                ...p,
                customerCode: customerCodeOf(p.proposalId),
              }))}
              name="Presentations"
            />
            <p className="panel-note">
              A successful presentation books a receipt and allocates it
              exactly as a manual payment would. A return raises the
              configured charge as its own invoice and collects nothing.
            </p>
          </Panel>
        </>
      ) : (
        <Panel
          title="Servicing requests"
          subtitle="Waivers, refunds and principal prepayments require a checker"
        >
          <div className="action-cards">
            <button onClick={() => receipt()} disabled={!maker}>
              <WalletCards />
              <b>Principal repayment</b>
              <small>
                Record a receipt and allocate surplus to principal.
              </small>
              <ArrowRight />
            </button>
            <button
              disabled={!maker}
              onClick={() =>
                form("Request interest waiver", "waiverRequest", [
                  nf("proposalId", "Facility", { options: facilityOptions }),
                  nf("amount", "Waiver amount (₹)", { type: "number" }),
                  nf("reference", "Waiver reason"),
                ])
              }
            >
              <FileText />
              <b>Interest waiver</b>
              <small>Request a waiver against billed interest dues.</small>
              <ArrowRight />
            </button>
            <button
              disabled={!maker}
              onClick={() =>
                form("Request refund", "refundRequest", [
                  nf("proposalId", "Facility", { options: facilityOptions }),
                  nf("receiptId", "Unallocated receipt", {
                    options: options(
                      data.receipts.filter((r) => r.unallocated > 0),
                      "id",
                    ),
                  }),
                  nf("amount", "Refund amount (₹)", { type: "number" }),
                  nf("reference", "Refund reason / bank reference"),
                ])
              }
            >
              <RefreshCw />
              <b>Customer refund</b>
              <small>Return unapplied funds with a reviewed request.</small>
              <ArrowRight />
            </button>
          </div>
          <Table
            cols={requestCols}
            rows={data.requests.filter((r) =>
              ["Waiver", "Refund"].includes(r.type),
            )}
            name="Servicing requests"
            onRow={(r) => setModal({ type: "request", id: r.id })}
          />
        </Panel>
      )}
    </>
  );
}
