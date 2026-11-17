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
  createProductTypeOptions,
  productTypeOptions,
  productTypeText,
} from "../forms/collateralMaster.js";
import { nf } from "../forms/fields.js";
import { unpadded } from "../forms/workflowForms.js";
import { indian } from "../utils/amount.js";
import { isinCheckDigitWarning, isinProblem } from "../utils/isin.js";
import { PartnerLink } from "./loans/trm-deal/PartnerLink.jsx";
import { date, num } from "../utils/format.js";
import { Skeleton } from "../components/Skeleton.jsx";

/* SAP's LongName holds 60 characters. Its required 15-character ShortName is not asked
   for: the server takes it from the long name, as the DS4 classes carry it. */
const LONG_NAME_MAX = 60;

/* The form's fields, three to a row: product type, ISIN, nominal value; the issuer across
   two columns beside the issue start; the long name, under the issuer (human, 2026-10-29),
   across two columns beside the LTV. Editing fixes the product type: SAP does not allow it
   to change. */
/* `records`: the security classes SAP listed for this page, for the duplicate ISIN check;
   the class being edited is not a duplicate of itself. */
function collateralFields(editing, records = []) {
  const duplicateOf = (isin) => {
    const v = String(isin ?? "").trim().toUpperCase();
    return v && records.find((r) => String(r.isin || "").toUpperCase() === v && r.id !== editing?.id);
  };
  return [
    editing
      ? nf("productType", "Product type", {
          compute: () => productTypeText(editing.productType),
          // Shown only: its text ("23C – Equity") is not a code; the edit sends the record's own
          // product type (edit below), which SAP looks up (human, 2026-11-03).
          submit: false,
          hint: "SAP does not allow the product type to change.",
          tip: "Fixed once the security class exists in SAP",
        })
      : // 23B Mutual Fund and 23C Equity only, as SAP returns them; the code is submitted.
        nf("productType", "Product type", {
          load: createProductTypeOptions,
          empty: "SAP returned neither 23B (Mutual Fund) nor 23C (Equity).",
          combo: true,
        }),
    /* ISIN (human, 2026-10-29): any characters may be typed; the ISIN rule and uniqueness
       are checked once the field is left. Red only when it is wrong: a structure the
       standard refuses or one another security class already holds (both block the save),
       or a check digit the standard computes differently (a red caution that does not).
       A valid ISIN no other class holds shows nothing. The server checks the same. */
    nf("isin", "ISIN", {
      tip: "12 characters: country code, issuer and security, check digit. Kept by LAS.",
      placeholder: "e.g. INE002A01018",
      size: "sm",
      maxLength: 20,
      checkOnLeave: true,
      check: (v) => {
        if (!v.isin) return undefined;
        const problem = isinProblem(v.isin);
        if (problem) return problem;
        const other = duplicateOf(v.isin);
        return other ? `ISIN ${String(v.isin).trim().toUpperCase()} is already recorded on security class ${other.securityClass}.` : undefined;
      },
      warn: (v) => isinCheckDigitWarning(v.isin),
    }),
    nf("nominalValue", "Nominal value (₹)", {
      tip: "The face value of one unit, as SAP records it",
      type: "amount",
      min: 0.01,
      minMessage: "Must be more than zero.",
      placeholder: "e.g. 10,00,000 or 10L",
    }),
    // SAP's business partners, as on the loan application: the BP number is submitted.
    nf("issuer", "Issuer", {
      // Two columns wide, so the business partners' names read in full in its list.
      span: 2,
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
    nf("longName", "Long name", {
      span: 2,
      maxLength: LONG_NAME_MAX,
      hint: `Up to ${LONG_NAME_MAX} characters, SAP's limit.`,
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
    form("New collateral", "collateralMasterCreate", collateralFields(null, result?.records), {}, {}, saved, 3, "Create collateral");
  const edit = (r) =>
    form(
      `Edit security class ${r.securityClass}`,
      "collateralMasterUpdate",
      collateralFields(r, result?.records),
      initialFor(r),
      { entitySet: r.entitySet, securityClass: r.securityClass, productType: r.productType },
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
    {
      key: "productType",
      label: "Product type",
      // With its description: "23C – Equity".
      render: (r) => productTypeText(r.productType, productTypes.find((t) => t.value === r.productType)?.label.split(" – ").slice(1).join(" – ")),
      export: (r) => productTypeText(r.productType),
    },
    {
      key: "longName",
      label: "Long name",
      wrap: true,
      render: (r) => <b>{r.longName || r.shortName || "—"}</b>,
    },
    {
      key: "issuerName",
      label: "Issuer",
      render: (r) => <b>{r.issuerName || "—"}</b>,
    },
    // The issuer is an SAP business partner: its code opens SAP's display of it (human, 2026-11-02).
    { key: "issuer", label: "Issuer code", render: (r) => <PartnerLink partner={r.issuer} />, export: (r) => unpadded(r.issuer) },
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
        subtitle="Securities eligible as collateral, with their ISIN and loan-to-value"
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
          <Skeleton variant="table" rows={6} label="Loading collateral master records" />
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
/*
 * A security class (Class ID) that opens its collateral master record, as a Facility No opens its
 * facility (human, 2026-11-04: the Limit Monitoring Report's numbers are links). The master is read
 * on the click; a class it does not hold says so.
 */
export function SecurityClassLink({ securityClass, empty = "—" }) {
  const [state, setState] = useState(null);
  const shown = String(securityClass ?? "").trim();
  if (!shown) return <>{empty}</>;
  const open = (e) => {
    e.stopPropagation();
    setState({ loading: true });
    Promise.all([collateralMasterRecords(), productTypeOptions().catch(() => [])])
      .then(([records, types]) => {
        const record = records.find((x) => String(x.securityClass).trim() === shown);
        setState(record ? { record, productType: types.find((t) => t.value === record.productType) } : { missing: true });
      })
      .catch((err) => setState({ error: err.message || String(err) }));
  };
  const close = () => setState(null);
  return (
    <>
      <button type="button" className="table-link" aria-label={`Display security class ${shown}`} onClick={open}>
        {shown}
      </button>
      {state?.record && <CollateralDetail record={state.record} productType={state.productType} onClose={close} />}
      {state && !state.record && !state.loading && (
        <Modal title={`Security class ${shown}`} onClose={close} band={false}>
          <div className="modal-body">
            <p className={state.error ? "error" : "panel-note"} role={state.error ? "alert" : "status"}>
              {state.error
                ? `The collateral master could not be read: ${state.error}`
                : `SAP's collateral master holds no security class ${shown}.`}
            </p>
          </div>
          <footer className="modal-foot">
            <Button secondary onClick={close}>
              Close
            </Button>
          </footer>
        </Modal>
      )}
    </>
  );
}

export function CollateralDetail({ record: r, productType, onClose }) {
  return (
    <Modal
      art="collateral"
      title={`Security class ${r.securityClass}`}
      // The long name only: SAP's 15-character short name is not shown (human, 2026-10-29).
      subtitle={r.longName}
      wide="preview"
      onClose={onClose}
    >
      <div className="modal-body">
        {details(
          [
            ["Security class", r.securityClass],
            ["Product type", productTypeText(r.productType, productType?.label.split(" – ").slice(1).join(" – "))],
            ["Class", `${r.entityLabel}${r.productCategory ? ` (category ${r.productCategory})` : ""}`],
            ["Long name", r.longName],
            [
              "Issuer",
              r.issuer ? (
                <>
                  <PartnerLink partner={r.issuer} />
                  {r.issuerName ? ` – ${r.issuerName}` : ""}
                </>
              ) : (
                ""
              ),
            ],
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
export function DeleteCollateral({ record, onClose, onDone }) {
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
      subtitle={`${record.entityLabel} · ${productTypeText(record.productType)}`}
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
