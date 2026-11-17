/*
 * TPI's change of account holder, written straight into TPI's database (human, 2026-11-17: "LAS writes to
 * TPI's database"; TPI has the tables, no API). TPI's database is Azure Database for MySQL (fsnxtdev). The
 * tables are docs/TPI-OWNERSHIP-TRANSFER.md's:
 *
 *   ownership_transfer       one per sale request, unique (company_code, sale_req_no)
 *   ownership_transfer_line  one per pledged line, unique (transfer_id, line_no)
 *
 * The connection is the LAS backend's own (.env, never sent to the browser); TLS, as Azure requires:
 *   TPI_DB_SERVER    e.g. fsnxtdev-dbserver.mysql.database.azure.com
 *   TPI_DB_NAME      the database
 *   TPI_DB_USER, TPI_DB_PASSWORD
 *   TPI_DB_PORT      3306 by default
 *
 * The POST body is tpi-transfer.mjs buildTransferRequest's (TPI's JSON names); the list comes back in the
 * same shape TPI's GET would give (transferFromTpi maps it), so the rest of LAS does not know it is a database.
 * What TPI's API would have checked, LAS checks here: one transfer per sale request (409), no open transfer
 * (03) of the same pledged line (409), quantities above 0. That each line is Pledged (02) with at least that
 * quantity is checked against TPI's pledging list by the caller (controllers/tpi-transfer.controller.mjs).
 */
import mysql from "mysql2/promise";
import { DomainError } from "../services/errors.mjs";
import { TRANSFER_STATUS, transferFromTpi } from "./tpi-transfer.mjs";
import { SALE_ORDER_STATUS, SALE_ORDER_TEXT, saleOrderFromTpi } from "./tpi-sale.mjs";

const text = (v) => String(v ?? "").trim();
const STATUS_DESC = { "03": "Transfer Initiated", "04": "Transferred", "07": "Transfer Rejected" };

export function tpiDbConfig(env = process.env) {
  const missing = ["TPI_DB_SERVER", "TPI_DB_NAME", "TPI_DB_USER", "TPI_DB_PASSWORD"].filter((k) => !text(env[k]));
  if (missing.length) throw new DomainError(`TPI's database is not set up in the LAS backend's .env (${missing.join(", ")}).`, 503);
  return {
    host: text(env.TPI_DB_SERVER),
    database: text(env.TPI_DB_NAME),
    user: text(env.TPI_DB_USER),
    password: String(env.TPI_DB_PASSWORD),
    port: Number(env.TPI_DB_PORT) || 3306,
    ssl: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    connectTimeout: 15000,
    connectionLimit: 4,
    timezone: "Z",
    decimalNumbers: true,
  };
}

let pool = null;
const db = () => (pool ||= mysql.createPool(tpiDbConfig()));
/* A database error in words (unreachable, refused login), as a DomainError. */
const failed = (e, doing) => {
  if (e instanceof DomainError) return e;
  const unreachable = ["ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "PROTOCOL_CONNECTION_LOST"].includes(e?.code);
  return new DomainError(`TPI's database ${unreachable ? "could not be reached" : "refused"} ${doing}: ${e?.message || e}`, unreachable ? 503 : 502);
};
const iso = (v) => (v instanceof Date ? v.toISOString() : text(v));

/* One record in TPI's JSON names, from its rows. */
const recordOf = (h, lines) => ({
  CompanyCode: h.company_code,
  SanctionNo: h.sanction_no,
  SaleReqNo: h.sale_req_no,
  CustomerNo: h.customer_no,
  CustomerName: h.customer_name,
  NewAccountHolder: h.new_account_holder,
  TargetDemat: h.target_demat,
  Status: h.status,
  StatusDesc: h.status_desc,
  TpiRef: h.tpi_ref || "",
  RejectReason: h.reject_reason || "",
  CreatedAt: iso(h.created_at),
  UpdatedAt: iso(h.updated_at),
  Collateral: lines.map((l) => ({
    Id: Number(l.id),
    LineNo: l.line_no,
    Security: l.security,
    ISIN: l.isin,
    DematNumber: l.demat_number || "",
    TransferQuantity: l.transfer_quantity == null ? null : Number(l.transfer_quantity),
    TransferredQuantity: l.transferred_quantity == null ? null : Number(l.transferred_quantity),
    Status: l.status,
    StatusDesc: l.status_desc,
    TransferredAt: l.transferred_at ? iso(l.transferred_at) : "",
    RejectReason: l.reject_reason || "",
  })),
});

/* Every transfer, mapped as tpi-transfer.mjs readTransfers gives them: { records, truncated, checkedAt }. */
export async function readTransfersDb({ companyCode = "" } = {}) {
  try {
    const [heads] = await db().query(
      `SELECT * FROM ownership_transfer ${companyCode ? "WHERE company_code = ?" : ""} ORDER BY id DESC`,
      companyCode ? [companyCode] : [],
    );
    if (!heads.length) return { records: [], truncated: false, checkedAt: new Date().toISOString() };
    const ids = heads.map((h) => Number(h.id));
    const [lines] = await db().query("SELECT * FROM ownership_transfer_line WHERE transfer_id IN (?) ORDER BY transfer_id, line_no", [ids]);
    const by = new Map(ids.map((id) => [id, []]));
    for (const l of lines) by.get(Number(l.transfer_id))?.push(l);
    return {
      records: heads.map((h) => transferFromTpi(recordOf(h, by.get(Number(h.id)) || []))),
      truncated: false,
      checkedAt: new Date().toISOString(),
    };
  } catch (e) {
    throw failed(e, "the transfer list");
  }
}

/*
 * One transfer (buildTransferRequest's body) inserted with its lines in one transaction, status 03.
 * Refused, with nothing written: 409 when this sale request already has a transfer, or a line has an open
 * one (03); 422 for a missing value. Resolves with the record as read back.
 */
export async function insertTransferDb(body) {
  const lines = Array.isArray(body?.Collateral) ? body.Collateral : [];
  for (const k of ["CompanyCode", "SanctionNo", "SaleReqNo", "CustomerNo", "CustomerName", "NewAccountHolder", "TargetDemat"])
    if (!text(body?.[k])) throw new DomainError(`${k} is required.`, 422);
  if (!lines.length) throw new DomainError("At least one collateral line is required.", 422);
  for (const l of lines) {
    if (!text(l.LineNo) || !text(l.Security) || !text(l.ISIN)) throw new DomainError("Every line needs LineNo, Security and ISIN.", 422);
    if (!(Number(l.TransferQuantity) > 0)) throw new DomainError(`Line ${l.LineNo}: TransferQuantity must be more than 0.`, 422);
  }
  let conn;
  try {
    conn = await db().getConnection();
  } catch (e) {
    throw failed(e, "the connection");
  }
  try {
    await conn.beginTransaction();
    const [dup] = await conn.query("SELECT id FROM ownership_transfer WHERE company_code = ? AND sale_req_no = ? FOR UPDATE", [
      text(body.CompanyCode),
      text(body.SaleReqNo),
    ]);
    if (dup.length) throw new DomainError(`TPI already holds a transfer for Sale Request ${text(body.SaleReqNo)}.`, 409);
    for (const l of lines) {
      const [open] = await conn.query(
        "SELECT t.sale_req_no FROM ownership_transfer_line l JOIN ownership_transfer t ON t.id = l.transfer_id " +
          "WHERE t.company_code = ? AND t.sanction_no = ? AND l.line_no = ? AND l.status = '03' FOR UPDATE",
        [text(body.CompanyCode), text(body.SanctionNo), text(l.LineNo)],
      );
      if (open.length) throw new DomainError(`Pledged line ${text(l.LineNo)} already has an open transfer in TPI (Sale Request ${open[0].sale_req_no}).`, 409);
    }
    const [head] = await conn.query(
      "INSERT INTO ownership_transfer (company_code, sanction_no, sale_req_no, customer_no, customer_name, new_account_holder, target_demat, status, status_desc) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        text(body.CompanyCode),
        text(body.SanctionNo),
        text(body.SaleReqNo),
        text(body.CustomerNo),
        text(body.CustomerName).slice(0, 80),
        text(body.NewAccountHolder).slice(0, 120),
        text(body.TargetDemat),
        TRANSFER_STATUS.initiated,
        STATUS_DESC["03"],
      ],
    );
    const id = Number(head.insertId);
    for (const l of lines)
      await conn.query(
        "INSERT INTO ownership_transfer_line (transfer_id, line_no, security, isin, demat_number, transfer_quantity, status, status_desc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [id, text(l.LineNo), text(l.Security), text(l.ISIN), text(l.DematNumber) || null, Number(l.TransferQuantity), TRANSFER_STATUS.initiated, STATUS_DESC["03"]],
      );
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e?.code === "ER_DUP_ENTRY") throw new DomainError(`TPI already holds a transfer for Sale Request ${text(body.SaleReqNo)}.`, 409);
    throw failed(e, "the transfer");
  } finally {
    conn.release();
  }
  const { records } = await readTransfersDb({ companyCode: text(body.CompanyCode) });
  return records.find((r) => r.saleReqNo === text(body.SaleReqNo)) || null;
}

/*
 * Read-only: TPI's own pledging lines of one sanction ({ lineNo, security, quantity, status }). TPI's line_no
 * is T003's line number only for pledges made since 2026-11-16; older ones carry TPI's own 00000001, 00000002,
 * so a transfer names the line by TPI's number, read here (TPI's GET has no LineNo since 2026-11-17).
 */
export async function pledgingLinesDb(companyCode, sanctionNo) {
  try {
    const [rows] = await db().query(
      "SELECT line_no, security, quantity, status FROM pledging WHERE company_code = ? AND sanction_no = ? ORDER BY line_no",
      [text(companyCode), text(sanctionNo)],
    );
    return rows.map((r) => ({ lineNo: text(r.line_no), security: text(r.security), quantity: Number(r.quantity) || 0, status: text(r.status) }));
  } catch (e) {
    throw failed(e, "the pledging lines");
  }
}

/*
 * The Collateral Sale's orders (tpi-sale.mjs; TPI's tables collateral_sale / collateral_sale_line,
 * docs/TPI-PROMPT-COLLATERAL-SALE.md), mapped as saleOrderFromTpi gives them: { records, truncated, checkedAt }.
 */
const num = (v) => (v == null ? null : Number(v));
const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : text(v).slice(0, 10));
export async function readSaleOrdersDb({ companyCode = "" } = {}) {
  try {
    const [heads] = await db().query(
      `SELECT * FROM collateral_sale ${companyCode ? "WHERE company_code = ?" : ""} ORDER BY id DESC`,
      companyCode ? [companyCode] : [],
    );
    if (!heads.length) return { records: [], truncated: false, checkedAt: new Date().toISOString() };
    const ids = heads.map((h) => Number(h.id));
    const [lines] = await db().query("SELECT * FROM collateral_sale_line WHERE sale_id IN (?) ORDER BY sale_id, line_no", [ids]);
    const by = new Map(ids.map((id) => [id, []]));
    for (const l of lines) by.get(Number(l.sale_id))?.push(l);
    return {
      records: heads.map((h) =>
        saleOrderFromTpi({
          CompanyCode: h.company_code,
          SanctionNo: h.sanction_no,
          SaleReqNo: h.sale_req_no,
          Attempt: h.attempt,
          CustomerNo: h.customer_no,
          CustomerName: h.customer_name,
          DematNumber: h.demat_number,
          Status: h.status,
          StatusDesc: h.status_desc,
          BrokerRef: h.broker_ref || "",
          ContractNote: h.contract_note || "",
          SettlementDate: h.settlement_date ? day(h.settlement_date) : "",
          // The proceeds' payment to the lender (TPI is the broker): LAS makes the receipt from these.
          UtrType: h.utr_type || "",
          UtrNo: h.utr_no || "",
          PaymentDate: h.payment_date ? day(h.payment_date) : "",
          RejectReason: h.reject_reason || "",
          CreatedAt: iso(h.created_at),
          UpdatedAt: iso(h.updated_at),
          Collateral: (by.get(Number(h.id)) || []).map((l) => ({
            Id: Number(l.id),
            LineNo: l.line_no,
            Security: l.security,
            ISIN: l.isin,
            SaleQuantity: num(l.sale_quantity),
            SoldQuantity: num(l.sold_quantity),
            SaleRate: num(l.sale_rate),
            GrossAmount: num(l.gross_amount),
            Charges: num(l.charges),
            NetAmount: num(l.net_amount),
            Status: l.status,
            StatusDesc: l.status_desc,
            SoldAt: l.sold_at ? iso(l.sold_at) : "",
            RejectReason: l.reject_reason || "",
          })),
        }),
      ),
      truncated: false,
      checkedAt: new Date().toISOString(),
    };
  } catch (e) {
    throw failed(e, "the sale orders");
  }
}

/*
 * One sale order (tpi-sale.mjs buildSaleOrder's body) inserted with its lines in one transaction, status 03.
 * Its Attempt is the next after the sale request's earlier ones (an earlier order TPI rejected). Refused,
 * with nothing written: 409 when the sale request has an order still open (03) or already sold (05); 422
 * for a missing value. Resolves with the record as read back.
 */
export async function insertSaleOrderDb(body) {
  const lines = Array.isArray(body?.Collateral) ? body.Collateral : [];
  for (const k of ["CompanyCode", "SanctionNo", "SaleReqNo", "CustomerNo", "CustomerName", "DematNumber"])
    if (!text(body?.[k])) throw new DomainError(`${k} is required.`, 422);
  if (!lines.length) throw new DomainError("At least one collateral line is required.", 422);
  for (const l of lines) {
    if (!text(l.LineNo) || !text(l.Security) || !text(l.ISIN)) throw new DomainError("Every line needs LineNo, Security and ISIN.", 422);
    if (!(Number(l.SaleQuantity) > 0)) throw new DomainError(`Line ${l.LineNo}: SaleQuantity must be more than 0.`, 422);
  }
  let conn;
  try {
    conn = await db().getConnection();
  } catch (e) {
    throw failed(e, "the connection");
  }
  try {
    await conn.beginTransaction();
    const [earlier] = await conn.query("SELECT attempt, status FROM collateral_sale WHERE company_code = ? AND sale_req_no = ? FOR UPDATE", [
      text(body.CompanyCode),
      text(body.SaleReqNo),
    ]);
    const live = earlier.find((r) => r.status !== SALE_ORDER_STATUS.rejected);
    if (live)
      throw new DomainError(`TPI already holds ${live.status === SALE_ORDER_STATUS.sold ? "a sold" : "an open"} sale order for Sale Request ${text(body.SaleReqNo)}.`, 409);
    const attempt = earlier.reduce((m, r) => Math.max(m, Number(r.attempt) || 0), 0) + 1;
    const [head] = await conn.query(
      "INSERT INTO collateral_sale (company_code, sanction_no, sale_req_no, attempt, customer_no, customer_name, demat_number, status, status_desc) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        text(body.CompanyCode),
        text(body.SanctionNo),
        text(body.SaleReqNo),
        attempt,
        text(body.CustomerNo),
        text(body.CustomerName).slice(0, 80),
        text(body.DematNumber),
        SALE_ORDER_STATUS.initiated,
        SALE_ORDER_TEXT["03"],
      ],
    );
    const id = Number(head.insertId);
    for (const l of lines)
      await conn.query(
        "INSERT INTO collateral_sale_line (sale_id, line_no, security, isin, sale_quantity, status, status_desc) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, text(l.LineNo), text(l.Security), text(l.ISIN), Number(l.SaleQuantity), SALE_ORDER_STATUS.initiated, SALE_ORDER_TEXT["03"]],
      );
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e?.code === "ER_DUP_ENTRY") throw new DomainError(`TPI already holds this sale order for Sale Request ${text(body.SaleReqNo)}.`, 409);
    throw failed(e, "the sale order");
  } finally {
    conn.release();
  }
  const { records } = await readSaleOrdersDb({ companyCode: text(body.CompanyCode) });
  return records.filter((r) => r.saleReqNo === text(body.SaleReqNo)).sort((a, b) => b.attempt - a.attempt)[0] || null;
}

/* Read-only: both tables' columns, for a first check. */
export async function checkTpiDb() {
  try {
    const [rows] = await db().query(
      "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_KEY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('ownership_transfer','ownership_transfer_line') ORDER BY TABLE_NAME, ORDINAL_POSITION",
    );
    return rows;
  } catch (e) {
    throw failed(e, "the check");
  }
}

export async function closeTpiDb() {
  await pool?.end().catch(() => {});
  pool = null;
}
