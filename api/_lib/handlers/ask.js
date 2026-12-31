// /api/budget/ask: questions about the household's money.
//   GET                                   -> { configured, monthCents }
//   POST { messages: [{ role, content }] } -> { answer, looked }
//
// The conversation lives in the browser and is sent along each time; nothing
// that is asked or answered is stored, only what the call cost.
const { requireUser, sendAuthError, rateLimit, HttpError } = require("../app-auth");
const { getSql, ensureTables } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");
const { configured, newUsage, recordUse } = require("../budget-claude");
const { answer } = require("../budget-ask");

const MAX_TURNS = 12;
const MAX_CHARS = 2000;

/** The last few turns, text only, starting and ending with the person. Pure. */
function readTurns(raw) {
  const turns = (Array.isArray(raw) ? raw : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, m.role === "user" ? MAX_CHARS : 6000) }))
    .filter((m) => m.content)
    .slice(-MAX_TURNS);
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== "user") {
    throw new HttpError(400, { error: "Type a question first." });
  }
  return turns;
}

const todayInToronto = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

module.exports = async (req, res) => {
  try {
    const { userId } = await requireUser(req);
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const sql = getSql();
    if (!sql) throw new HttpError(503, { error: "The database isn't configured yet." });
    await ensureTables(sql);
    const household = await resolveHousehold(sql, userId);

    if (req.method === "GET") {
      const [{ micros }] = await sql`
        SELECT COALESCE(SUM(cost_micros), 0)::float8 AS micros FROM budget_ai_calls
         WHERE household_id = ${household.id}
           AND created_at >= date_trunc('month', now() AT TIME ZONE 'America/Toronto') AT TIME ZONE 'America/Toronto'
      `;
      return res.status(200).json({ configured: configured(), monthCents: Math.round(micros / 10000) });
    }

    const turns = readTurns(req.body?.messages);
    await rateLimit(sql, `ai-ask:${household.id}`, 150, 86400, "That's enough questions for one day.");
    const usage = newUsage();
    try {
      const { answer: text, used } = await answer(
        sql,
        household,
        { userId, turns, today: todayInToronto() },
        { usage }
      );
      return res.status(200).json({ ok: true, answer: text, lookups: used.length });
    } finally {
      await recordUse(sql, { userId, householdId: household.id, kind: "ask", usage });
    }
  } catch (err) {
    return sendAuthError(res, err);
  }
};
module.exports.readTurns = readTurns;
