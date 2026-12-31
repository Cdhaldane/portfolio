// /api/budget/check: Claude looks a statement over before it is saved.
//
// POST { accountId | newAccount: { kind, label }, rows, statement: { bank,
//        kind, holder, start, end, checks } }
//   -> { review: { account, changes, problems, summary } }
//
// Saves nothing. The rows go through the same prepareImport() the save uses,
// so Claude sees exactly what would be stored, and only the rows that are new.
const { requireUser, sendAuthError, rateLimit, HttpError } = require("../app-auth");
const { getSql, ensureTables } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");
const { prepareImport, publicRow, readStatement } = require("../budget-import");
const { checkStatement, newUsage, recordUse } = require("../budget-claude");
const { loadContext } = require("../budget-ask");
const { readUpload } = require("./upload");

// A statement is a few dozen rows. Past this it's somebody's whole history in
// one CSV, which the rules and the history handle.
const MAX_CHECK_ROWS = 400;

module.exports = async (req, res) => {
  try {
    const { userId } = await requireUser(req);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const sql = getSql();
    if (!sql) throw new HttpError(503, { error: "The database isn't configured yet." });
    await ensureTables(sql);
    const household = await resolveHousehold(sql, userId);
    const { account, rows } = await readUpload(sql, household, req.body);
    const prepared = await prepareImport(sql, household, account, rows);
    if (!prepared.toInsert.length) return res.status(200).json({ ok: true, review: null, reason: "nothing_new" });
    if (prepared.toInsert.length > MAX_CHECK_ROWS) {
      return res.status(200).json({ ok: true, review: null, reason: "too_long" });
    }

    await rateLimit(sql, `ai-check:${household.id}`, 100, 86400, "That's enough checks for one day.");
    const ctx = await loadContext(sql, household);
    const raw = req.body?.statement || {};
    const usage = newUsage();
    let review;
    try {
      review = await checkStatement(
        {
          statement: {
            ...readStatement(raw),
            bank: raw.bank,
            kind: raw.kind,
            holder: raw.holder,
            checks: Array.isArray(raw.checks) ? raw.checks.slice(0, 10) : [],
          },
          account: account.id ? account : { ...account, label: req.body?.newAccount?.label },
          accounts: ctx.accounts,
          bills: ctx.bills,
          members: ctx.people.map((p) => p.name),
          rows: prepared.toInsert.map(publicRow),
          duplicateCount: prepared.duplicateCount,
        },
        { usage }
      );
    } finally {
      await recordUse(sql, { userId, householdId: household.id, kind: "check", usage });
    }
    return res.status(200).json({ ok: true, review });
  } catch (err) {
    return sendAuthError(res, err);
  }
};
