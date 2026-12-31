// /api/budget/read: a statement in a layout the built-in readers don't know.
//
// POST { lines: ["printed line", …] } -> { statement: { bank, kind, rows, … } }
//
// The PDF itself never leaves the browser: it sends the text it pulled out,
// with long numbers masked and address lines dropped, and they're masked again
// here. Saves nothing; what comes back goes through the usual preview.
const { requireUser, sendAuthError, rateLimit, HttpError } = require("../app-auth");
const { getSql, ensureTables } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");
const { newUsage, readStatementText, recordUse } = require("../budget-claude");

const MAX_LINES = 1500;

module.exports = async (req, res) => {
  try {
    const { userId } = await requireUser(req);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const lines = (Array.isArray(req.body?.lines) ? req.body.lines : [])
      .filter((l) => typeof l === "string" && l.trim());
    if (lines.length < 5) {
      throw new HttpError(422, { error: "There's no text in that PDF. A scan or photo can't be read; download the statement from the bank instead." });
    }
    if (lines.length > MAX_LINES) {
      throw new HttpError(413, { error: "That PDF is too long to read in one go. Upload one month at a time." });
    }
    const sql = getSql();
    if (!sql) throw new HttpError(503, { error: "The database isn't configured yet." });
    await ensureTables(sql);
    const household = await resolveHousehold(sql, userId);
    await rateLimit(sql, `ai-read:${household.id}`, 40, 86400, "That's enough new layouts for one day.");
    const usage = newUsage();
    let statement;
    try {
      statement = await readStatementText(lines, { usage });
    } finally {
      await recordUse(sql, { userId, householdId: household.id, kind: "read", usage });
    }
    if (!statement) {
      throw new HttpError(422, { error: "That doesn't look like a bank or card statement with transactions in it." });
    }
    return res.status(200).json({ ok: true, statement });
  } catch (err) {
    return sendAuthError(res, err);
  }
};
