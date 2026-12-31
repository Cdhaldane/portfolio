// Vercel serverless function — /api/budget/upload
//
// POST { accountId | newAccount: { kind }, filename?, commit, statement?,
//        rows: [{ postedDate, merchantRaw, amountCents, countPct?, category? }] }
// DELETE ?batchId=…   undo one saved statement
//
// Two-phase by design: commit defaults to false (a strict `=== true` check)
// so a client bug can never silently write data. Both phases go through
// prepareImport() (budget-import.js), and only the commit writes. A preview
// may name an account that doesn't exist yet (newAccount); a commit may not.
//
// accountId is re-checked against the caller's own HOUSEHOLD on every
// request; there is no path from one household's upload into another's data.
const { requireUser, sendAuthError, HttpError } = require("../app-auth");
const { getSql, ensureTables, accountForHousehold } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");
const { FILENAME_MAX, MAX_ROWS_PER_UPLOAD } = require("../budget-normalize");
const { prepareImport, publicRow, readStatement } = require("../budget-import");
const { KINDS } = require("./accounts");

// The preview echoes every new row. Capped so a pathological upload can't
// return a megabyte of JSON; a real statement is a few dozen rows.
const MAX_PREVIEW_ROWS = 500;

/** The account and rows a request names, checked. Shared with check.js. */
async function readUpload(sql, household, body, { needAccount = false } = {}) {
  let account;
  if (!needAccount && body?.newAccount) {
    const kind = KINDS.includes(body.newAccount.kind) ? body.newAccount.kind : "card";
    account = { id: null, kind, label: "", bank: "other", last4: null, shared: false };
  } else {
    const accountId = parseInt(body?.accountId, 10);
    if (!Number.isInteger(accountId)) {
      throw new HttpError(400, { error: "A valid accountId is required." });
    }
    account = await accountForHousehold(sql, accountId, household.id);
    if (!account) throw new HttpError(404, { error: "No such account." });
  }
  const rows = body?.rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new HttpError(400, { error: "No rows to import." });
  }
  if (rows.length > MAX_ROWS_PER_UPLOAD) {
    throw new HttpError(400, {
      error: `A single upload is capped at ${MAX_ROWS_PER_UPLOAD} rows — split the file and try again.`,
    });
  }
  return { account, rows };
}

async function save(sql, res, { userId, household, account, prepared, filename, statement, rowCount }) {
  const { toInsert, duplicateCount, rejectedCount } = prepared;
  // user_id records WHO uploaded (attribution); household_id is what every
  // read filters on.
  const [batch] = await sql`
    INSERT INTO budget_upload_batches
      (user_id, household_id, account_id, filename, row_count, inserted_count, duplicate_count,
       rejected_count, period_start, period_end, checks_ok)
    VALUES
      (${userId}, ${household.id}, ${account.id}, ${filename || null}, ${rowCount}, ${toInsert.length},
       ${duplicateCount}, ${rejectedCount}, ${statement.start}, ${statement.end}, ${statement.checksOk})
    RETURNING id
  `;

  // One transaction() call (a single round trip) for all rows. The UNIQUE
  // (household_id, dedup_hash) + ON CONFLICT DO NOTHING is what decides what
  // gets inserted, even if the other person is saving the same statement.
  let insertedCount = 0;
  if (toInsert.length > 0) {
    const results = await sql.transaction(
      toInsert.map(
        (row) => sql`
          INSERT INTO budget_transactions
            (user_id, household_id, account_id, batch_id, posted_date, merchant_raw, merchant_clean, amount_cents, category, count_pct, dedup_hash)
          VALUES
            (${userId}, ${household.id}, ${account.id}, ${batch.id}, ${row.postedDate}, ${row.merchantRaw}, ${row.merchantClean}, ${row.amountCents}, ${row.category}, ${row.countPct}, ${row.hash})
          ON CONFLICT (household_id, dedup_hash) DO NOTHING
          RETURNING id
        `
      )
    );
    insertedCount = results.reduce((sum, r) => sum + r.length, 0);
  }
  if (insertedCount !== toInsert.length) {
    await sql`
      UPDATE budget_upload_batches
         SET inserted_count = ${insertedCount},
             duplicate_count = ${duplicateCount + (toInsert.length - insertedCount)}
       WHERE id = ${batch.id} AND household_id = ${household.id}
    `;
  }

  // An account added without its number learns it from the first statement,
  // which is how the next upload finds its own way here.
  if (statement.last4) {
    await sql`
      UPDATE budget_accounts SET last4 = ${statement.last4}
       WHERE id = ${account.id} AND household_id = ${household.id} AND last4 IS NULL
    `;
  }

  return res.status(200).json({
    ok: true,
    commit: true,
    batchId: batch.id,
    insertedCount,
    duplicateCount: Math.max(0, rowCount - insertedCount - rejectedCount),
    rejectedCount,
    excludedCount: toInsert.filter((r) => r.countPct === 0).length,
  });
}

async function undo(sql, req, res, household) {
  const batchId = parseInt(req.query?.batchId, 10);
  if (!Number.isInteger(batchId)) {
    return res.status(400).json({ error: "A valid batchId is required." });
  }
  const [batch] = await sql`
    SELECT id FROM budget_upload_batches WHERE id = ${batchId} AND household_id = ${household.id}
  `;
  if (!batch) return res.status(404).json({ error: "That upload is already gone." });
  const [removed] = await sql.transaction([
    sql`DELETE FROM budget_transactions WHERE batch_id = ${batchId} AND household_id = ${household.id} RETURNING id`,
    sql`DELETE FROM budget_upload_batches WHERE id = ${batchId} AND household_id = ${household.id}`,
  ]);
  return res.status(200).json({ ok: true, removed: removed.length });
}

/** Every import, newest first, so one that went wrong can be taken back. */
async function history(sql, res, household) {
  const imports = await sql`
    SELECT b.id, b.account_id, b.filename, b.created_at, COUNT(t.id)::int AS rows,
           to_char(COALESCE(b.period_start, MIN(t.posted_date)), 'YYYY-MM-DD') AS first_date,
           to_char(COALESCE(b.period_end, MAX(t.posted_date)), 'YYYY-MM-DD') AS last_date
      FROM budget_upload_batches b
      JOIN budget_transactions t ON t.batch_id = b.id AND t.household_id = b.household_id
     WHERE b.household_id = ${household.id}
     GROUP BY b.id
     ORDER BY last_date DESC, b.id DESC
     LIMIT 300
  `;
  return res.status(200).json({ ok: true, imports });
}

module.exports = async (req, res) => {
  let userId;
  try {
    ({ userId } = await requireUser(req));
  } catch (err) {
    return sendAuthError(res, err);
  }

  if (!["GET", "POST", "DELETE"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const sql = getSql();
  if (!sql) {
    return res.status(503).json({ error: "The database isn't configured yet." });
  }

  try {
    await ensureTables(sql);
    const household = await resolveHousehold(sql, userId);
    if (req.method === "GET") return await history(sql, res, household);
    if (req.method === "DELETE") return await undo(sql, req, res, household);

    const commit = req.body?.commit === true;
    const { account, rows } = await readUpload(sql, household, req.body, { needAccount: commit });
    const prepared = await prepareImport(sql, household, account, rows);

    if (commit) {
      return await save(sql, res, {
        userId,
        household,
        account,
        prepared,
        filename: String(req.body?.filename || "").trim().slice(0, FILENAME_MAX),
        statement: readStatement(req.body?.statement),
        rowCount: rows.length,
      });
    }

    return res.status(200).json({
      ok: true,
      commit: false,
      accountKind: account.kind,
      totalRows: rows.length,
      newCount: prepared.toInsert.length,
      duplicateCount: prepared.duplicateCount,
      rejectedCount: prepared.rejectedCount,
      rejectedSamples: prepared.rejectedSamples,
      uncategorizedCount: prepared.uncategorizedCount,
      excludedCount: prepared.toInsert.filter((r) => r.countPct === 0).length,
      copyOf: prepared.copyOf, // { account, rows }: already saved over there
      // Keyed by the row's index in the submitted array.
      rows: prepared.toInsert.slice(0, MAX_PREVIEW_ROWS).map(publicRow),
    });
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json(err.payload);
    console.error("Budget upload error:", err);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};
module.exports.readUpload = readUpload;
