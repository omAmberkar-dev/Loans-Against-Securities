/*
 * Collateral master maintenance: the SAP security classes (ZFS_SD_TRMSECCLASS) that
 * collateral is recorded against, created, changed and deleted directly — there is no
 * maker-checker step. The list is the page; "New collateral" opens the form in the
 * shared form dialog, as "New application" does, and Edit opens the same form loaded
 * with the record.
 *
 * The ISIN and LTV % are kept by LAS: the SAP service has no property for either.
 */
import React, { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { getBusinessPartners } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { details } from "../modals/details/detailsGrid.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import {
  collateralMasterRecords,
  productTypeOptions,
} from "../forms/collateralMaster.js";
import { nf } from "../forms/fields.js";
import { unpadded } from "../forms/workflowForms.js";
import { indian } from "../utils/amount.js";
import { isinCheckDigitWarning, isinProblem } from "../utils/isin.js";
import { date, num } from "../utils/format.js";

/* SAP's LongName holds 60 characters. Its required 15-character ShortName is not asked
   for: the server takes it from the long name, as the DS4 classes carry it. */
const LONG_NAME_MAX = 60;

/* The form's fields, three to a row: product type, ISIN, nominal value; the long name
   across two columns beside the issuer; issue start and LTV. Editing fixes the product
   type: SAP does not allow it to change. */
function collateralFields(editing) {
  return [
    editing
      ? nf("productType", "Product type", {
          compute: () => editing.productType,
          hint: "SAP does not allow the product type to change.",
          tip: "Fixed once the security class exists in SAP",
        })
      : // SAP's product types (ZFS_SD_TRMMASTER); the code is submitted.
        nf("productType", "Product type", {
          load: productTypeOptions,
          empty: "SAP returned no product types.",
          combo: true,
        }),
    nf("isin", "ISIN", {
      tip: "12 characters: country code, issuer and security, check digit. Kept by LAS.",
      placeholder: "e.g. INE002A01018",
      check: (v) => (v.isin ? isinProblem(v.isin) || undefined : undefined),
      warn: (v) => isinCheckDigitWarning(v.isin),
    }),
    nf("nominalValue", "Nominal value (₹)", {
      tip: "The face value of one unit, as SAP records it",
      type: "amount",
      min: 0.01,
      minMessage: "Must be more than zero.",
      placeholder: "e.g. 10,00,000 or 10L",
    }),
    nf("longName", "Long name", {
      span: 2,
      maxLength: LONG_NAME_MAX,
      hint: `Up to ${LONG_NAME_MAX} characters, SAP's limit.`,
    }),
    // SAP's business partners, as on the loan application: the BP number is submitted.
    nf("issuer", "Issuer", {
      tip: "The SAP business partner that issued the security",
      load: () =>
        getBusinessPartners().then((r) =>
          r.records.map((p) => ({
            value: p.partner,
            label: p.name
              ? `${unpadded(p.partner)} – ${p.name}`
              : unpadded(p.partner),
          })),
        ),
      empty: "SAP returned no business partners.",
      combo: true,
    }),
    nf("issueStart", "Issue start", {
      type: "date",
      tip: "The date the security was issued",
    }),
    nf("ltvPercent", "LTV (%)", {
      type: "percent",
      placeholder: "e.g. 50%",
      tip: "How much can be lent against this security. Loan applications take it from here.",
    }),
  ];
}

const initialFor = (r) =>
  r
    ? {
        nominalValue: r.nominalValue ? indian(r.nominalValue) : "",
        longName: r.longName || r.shortName,
        issuer: r.issuer,
        issueStart: r.issueStart,
        isin: r.isin,
        ltvPercent: r.ltvPercent == null ? "" : r.ltvPercent + "%",
      }
    : {};

export function CollateralMasterPage() {
  const { data, form, maker } = useWorkspace();
  const [result, setResult] = useState(null),
    [error, setError] = useState(""),
    [productTypes, setProductTypes] = useState([]),
    [deleting, setDeleting] = useState(null),
    // The record whose details are open (the security class hotspot).
    [viewing, setViewing] = useState(null),
    // The record just created or changed, listed first so it is in view.
    [recent, setRecent] = useState("");
  const load = () =>
    collateralMasterRecords()
      .then((records) => {
        setResult({ records });
        setError("");
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [data]);
  useEffect(() => {
    productTypeOptions()
      .then(setProductTypes)
      .catch(() => setProductTypes([]));
  }, []);
  /* Once SAP has answered and the dialog has closed: list the record first. The list
     itself reloads with the workspace. */
  const saved = (r) => setRecent(r.id); // "<entity set>/<security class>", the row's id
  const create = () =>
    form("New collateral", "collateralMasterCreate", collateralFields(null), {}, {}, saved, 3, "Create collateral");
  const edit = (r) =>
    form(
      `Edit security class ${r.securityClass}`,
      "collateralMasterUpdate",
      collateralFields(r),
      initialFor(r),
      { entitySet: r.entitySet, securityClass: r.securityClass },
      saved,
      3,
      "Update collateral",
    );
  const rows = (result?.records || [])
    .slice()
    .sort((a, b) => (b.id === recent) - (a.id === recent));
  const cols = [
    {
      key: "securityClass",
      label: "Security class",
      render: (r) => <b>{r.securityClass}</b>,
    },
    { key: "productType", label: "Product type" },
    {
      key: "longName",
      label: "Long name",
      wrap: true,
      render: (r) => <b>{r.longName || r.shortName || "—"}</b>,
    },
    {
      key: "issuerName",
      label: "Issuer",
      render: (r) => (
        <>
          <b>{r.issuerName || "—"}</b>
          <small>{unpadded(r.issuer)}</small>
        </>
      ),
      export: (r) => `${unpadded(r.issuer)} ${r.issuerName}`.trim(),
    },
    {
      key: "issueStart",
      label: "Issue start",
      render: (r) => (r.issueStart ? date(r.issueStart) : ""),
      export: (r) => (r.issueStart ? date(r.issueStart) : ""),
    },
    {
      key: "nominalValue",
      label: "Nominal value (₹)",
      render: (r) => num(r.nominalValue),
    },
    { key: "isin", label: "ISIN", render: (r) => r.isin || "—" },
    {
      key: "ltvPercent",
      label: "LTV (%)",
      numeric: true,
      render: (r) => (r.ltvPercent == null ? "—" : r.ltvPercent + "%"),
    },
    ...(maker
      ? [
          {
            key: "actions",
            label: "Actions",
            render: (r) => (
              <span className="row-actions">
                <button
                  className="text-button"
                  data-tip="Change this security class in SAP"
                  onClick={() => edit(r)}
                >
                  Edit
                </button>
                <button
                  className="text-button danger-text"
                  data-tip="Flag this security class for deletion in SAP"
                  onClick={() => setDeleting(r)}
                >
                  Delete
                </button>
              </span>
            ),
            export: () => "",
          },
        ]
      : []),
  ];
  return (
    <>
      <Panel
        title="Collateral master records"
        subtitle="SAP security classes (bonds and investment certificates) recorded in the LAS collateral table (ZFS_LAS_WEB_T002), with their ISIN and LTV"
        action={
          maker && (
            <Button onClick={create} tip="Create a security class in SAP">
              <Plus size={16} />
              New collateral
            </Button>
          )
        }
      >
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !result ? (
          <p>Loading collateral master records…</p>
        ) : (
          <Table
            cols={cols}
            rows={rows}
            name="Collateral master"
            filterKey="productType"
            filters={productTypes.map((t) => t.value)}
            onRow={setViewing}
            filterLabel="product types"
          />
        )}
      </Panel>
      {viewing && (
        <CollateralDetail
          record={viewing}
          productType={productTypes.find((t) => t.value === viewing.productType)}
          onClose={() => setViewing(null)}
        />
      )}
      {deleting && (
        <DeleteCollateral
          record={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            setDeleting(null);
            return load();
          }}
        />
      )}
    </>
  );
}

/* One record's details, opened from its security class in the list: what SAP holds
   for the class and its ISIN and LTV from ZFS_LAS_WEB_T002. Read-only: Edit and Delete stay on
   the record's row. */
function CollateralDetail({ record: r, productType, onClose }) {
  return (
    <Modal
      title={`Security class ${r.securityClass}`}
      subtitle={r.longName || r.shortName}
      onClose={onClose}
    >
      <div className="modal-body">
        {details(
          [
            ["Security class", r.securityClass],
            ["Product type", productType ? productType.label : r.productType],
            ["Class", `${r.entityLabel}${r.productCategory ? ` (category ${r.productCategory})` : ""}`],
            ["Long name", r.longName],
            ["Short name", r.shortName],
            ["Issuer", r.issuerName ? `${unpadded(r.issuer)} – ${r.issuerName}` : unpadded(r.issuer)],
            ["Issue start", r.issueStart && date(r.issueStart)],
            ["Nominal value", r.nominalValue != null && `${num(r.nominalValue)} ${r.currency || ""}`.trim()],
          ],
          "SAP security class",
        )}
        {/* Not kept yet is worth saying here: "Not set", never an assumed value. */}
        {details(
          [
            ["ISIN", r.isin || "Not set"],
            ["LTV (%)", r.ltvPercent != null ? r.ltvPercent + "%" : "Not set"],
          ],
          "Kept by LAS",
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}

/* Deleting a class removes it from SAP, so it is confirmed first. */
function DeleteCollateral({ record, onClose, onDone }) {
  const { act } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await act("collateralMasterDelete", {
        entitySet: record.entitySet,
        securityClass: record.securityClass,
      });
      await onDone();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Delete security class ${record.securityClass}`}
      subtitle={`${record.entityLabel} · ${record.productType}`}
      onClose={onClose}
    >
      <div className="modal-body">
        <p>
          <b>{record.longName || record.shortName}</b> is flagged for deletion
          in SAP (status 2) and leaves this list, and LAS forgets its ISIN and
          LTV. SAP refuses the deletion if the class is still in use.
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button danger disabled={busy} onClick={remove}>
          <Trash2 size={16} />
          {busy ? "Deleting…" : "Delete collateral"}
        </Button>
      </footer>
    </Modal>
  );
}
