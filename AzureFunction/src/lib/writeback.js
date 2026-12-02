"use strict";

// Shared by the save endpoints: SQL connection, CORS, payload validation and
// the call to a save procedure with the usp_SaveAssessments contract
// (@BatchId, @Context/@Report, @SavedBy, @Payload -> @Status, @Inserted, @Updated, @Deleted
// plus a conflict result set with Key1-Key3).

const sql = require("mssql");

let pool = null;

/**
 * Two ways to connect:
 *  - SQL_SERVER + SQL_DATABASE: Microsoft Entra ID, no password. Uses
 *    DefaultAzureCredential - your `az login` locally, the Function App's
 *    managed identity in Azure.
 *  - SQL_CONNECTION_STRING: classic SQL login with user name and password.
 */
function connectionConfig() {
  const server   = process.env.SQL_SERVER?.trim();
  const database = process.env.SQL_DATABASE?.trim();
  if (server && database) {
    return {
      server: server.replace(/^tcp:/i, "").replace(/,\d+$/, ""),
      database,
      authentication: { type: "azure-active-directory-default", options: {} },
      options: { encrypt: true },
    };
  }
  const connStr = process.env.SQL_CONNECTION_STRING?.trim();
  if (connStr && !connStr.includes("<server>") && !connStr.includes("YOUR_SERVER")) return connStr;
  throw new Error("Set SQL_SERVER and SQL_DATABASE (Entra ID) or SQL_CONNECTION_STRING in the application settings.");
}

async function getPool() {
  if (pool) return pool;
  pool = await new sql.ConnectionPool(connectionConfig()).connect();
  return pool;
}

// The visual sends the function key as ?code=, so only Content-Type needs allowing.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MAX_ROWS    = 10000;
const MAX_KEYS    = 3;
const MAX_COMMENT = 2000;
const MAX_AMOUNT  = 1e15;   // DECIMAL(19,4)
const UUID_RE     = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(status, body) {
  return { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const isTextOrNull = v => v === null || v === undefined || typeof v === "string";

/** "2026-11-30" and a real calendar date. */
function isIsoDate(v) {
  const m = typeof v === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const MAX_DETAILS = 20;

/** Detail values at the time of the comment: [{ label, value }], at most 4000 characters as JSON. */
function validateDetails(d) {
  if (d === undefined || d === null) return null;
  if (!Array.isArray(d) || d.length > MAX_DETAILS) return `details must be a list of at most ${MAX_DETAILS} values.`;
  for (const x of d) {
    if (!x || typeof x !== "object" || typeof x.label !== "string" || !x.label.trim() || x.label.length > 200)
      return "Each detail value needs a label (max 200 characters).";
    if (x.value !== null && !(typeof x.value === "number" && Number.isFinite(x.value) && Math.abs(x.value) < MAX_AMOUNT))
      return "Each detail value must be a number or null.";
  }
  if (JSON.stringify(d).length > 4000) return "details is too long (max 4000 characters).";
  return null;
}

/** Returns an error message, or null. `keyCount` forces an exact number of keys. */
function validatePayload(body, { keyCount } = {}) {
  if (!body || typeof body !== "object")                   return "Body must be a JSON object.";
  if (!UUID_RE.test(body.batchId ?? ""))                   return "batchId must be a UUID.";
  if (typeof body.context !== "string" || !body.context.trim()) return "Missing context.";
  if (body.context.length > 100)                           return "context is too long (max 100).";
  const rows = body.rows;
  if (!Array.isArray(rows) || rows.length === 0)           return "Nothing to save.";
  if (rows.length > MAX_ROWS)                              return `Too many rows (max ${MAX_ROWS}).`;
  for (const r of rows) {
    if (!r || typeof r !== "object")                       return "Each row must be an object.";
    if (!Array.isArray(r.keys) || r.keys.length === 0 || r.keys.length > MAX_KEYS
        || !r.keys.every(k => typeof k === "string" && k.length <= 200) || !r.keys[0])
      return `Each row needs 1-${MAX_KEYS} text keys (max 200 characters).`;
    if (keyCount && (r.keys.length !== keyCount || r.keys.some(k => !k.trim())))
      return `Radnøkkel must be exactly ${keyCount} fields.`;
    for (const f of ["category", "comment", "originalCategory", "originalComment"])
      if (!isTextOrNull(r[f])) return `${f} must be text or null.`;
    if ((r.comment ?? "").length > MAX_COMMENT) return `Comment is too long (max ${MAX_COMMENT}).`;
    if ((r.category ?? "").length > 50)         return "Category is too long (max 50).";
    if (r.amount !== undefined && r.amount !== null
        && !(typeof r.amount === "number" && Number.isFinite(r.amount) && Math.abs(r.amount) < MAX_AMOUNT))
      return "amount must be a number or null.";
    if (r.snapshotDate !== undefined && r.snapshotDate !== null && !isIsoDate(r.snapshotDate))
      return "snapshotDate must be a date (YYYY-MM-DD) or null.";
    const detailsError = validateDetails(r.details);
    if (detailsError) return detailsError;
  }
  return null;
}

/**
 * Who saved: the platform-verified user when App Service Authentication
 * (Easy Auth) is enabled, otherwise USERPRINCIPALNAME() sent by the visual
 * (client-supplied - fine for an audit trail, not proof of identity).
 */
function savedBy(request, body) {
  const verified = request.headers.get("x-ms-client-principal-name");
  if (verified) return verified;
  if (typeof body.user === "string" && body.user.trim()) return body.user.trim().slice(0, 200);
  return "PowerBI";
}

/**
 * Builds an HTTP handler that validates the payload and calls `procedure`.
 * `contextParam` is the procedure's name for the visual's Kontekst (Context or Report).
 */
function saveHandler({ name, procedure, contextParam, keyCount }) {
  return async (request, context) => {
    if (request.method === "OPTIONS") return { status: 204, headers: CORS_HEADERS };

    let body;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: "Request body is not valid JSON." });
    }
    const invalid = validatePayload(body, { keyCount });
    if (invalid) return json(400, { error: invalid });

    const { batchId, rows } = body;
    const ctx = body.context.trim();
    context.log(`[${name}] batch=${batchId} context=${ctx} rows=${rows.length}`);

    try {
      const db = await getPool();
      const result = await db.request()
        .input("BatchId", sql.UniqueIdentifier, batchId)
        .input(contextParam, sql.NVarChar(100), ctx)
        .input("SavedBy", sql.NVarChar(200), savedBy(request, body))
        .input("Payload", sql.NVarChar(sql.MAX), JSON.stringify({ rows }))
        .output("Status",   sql.VarChar(20))
        .output("Inserted", sql.Int)
        .output("Updated",  sql.Int)
        .output("Deleted",  sql.Int)
        .execute(procedure);

      const out = result.output;
      if (out.Status === "conflict") {
        const conflicts = (result.recordset ?? []).map(r => ({
          keys:       [r.Key1, r.Key2, r.Key3].filter(k => k !== ""),
          category:   r.CurrentCategory,
          comment:    r.CurrentComment,
          modifiedBy: r.ModifiedBy,
          modifiedAt: r.ModifiedAt,
        }));
        context.log(`[${name}] batch=${batchId} rejected: ${conflicts.length} conflict(s)`);
        return json(409, { status: "conflict", conflicts });
      }
      return json(200, {
        status:   out.Status,          // "saved" | "duplicate"
        inserted: out.Inserted,
        updated:  out.Updated,
        deleted:  out.Deleted,
        savedAt:  new Date().toISOString(),
      });

    } catch (err) {
      const number = err.number ?? err.originalError?.info?.number;
      if (number === 50400) return json(400, { error: err.message });

      context.error(`[${name}] Database error:`, err);
      pool = null;   // reconnect on next call
      return json(500, { error: "Database error. See function logs for details." });
    }
  };
}

module.exports = { saveHandler, validatePayload, CORS_HEADERS };
