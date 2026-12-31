// Vercel serverless function — POST /api/budget/categorize
// Backfills categories for the household's existing *uncategorized* rows
// using the household's own rules first, then the built-in defaults (same
// categoryFor the ingest path uses, so a re-upload and a backfill can never
// disagree). What the rules don't know goes to Claude, by merchant name, and
// anything Claude isn't sure of stays uncategorized. Rows anyone already
// categorized by hand are never touched.
const { requireUser, sendAuthError } = require("../app-auth");
const { getSql, ensureTables } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");
const { categoryFor } = require("../budget-normalize");
const { configured, newUsage, recordUse, sortMerchants } = require("../budget-claude");

const MAX_MERCHANTS = 250;

/** Uncategorized merchants, the ones that matter most first. */
function looseMerchants(rows) {
  const byName = new Map();
  for (const r of rows) {
    const m = byName.get(r.merchant_clean) || { merchant: r.merchant_clean, total: 0, count: 0 };
    m.total += r.amount_cents;
    m.count += 1;
    byName.set(r.merchant_clean, m);
  }
  return [...byName.values()]
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total))
    .slice(0, MAX_MERCHANTS)
    .map((m) => ({ merchant: m.merchant, typicalCents: Math.round(m.total / m.count), count: m.count }));
}

module.exports = async (req, res) => {
  let userId;
  try {
    ({ userId } = await requireUser(req));
  } catch (err) {
    return sendAuthError(res, err);
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const sql = getSql();
  if (!sql) {
    return res.status(503).json({ error: "The database isn't configured yet." });
  }

  try {
    await ensureTables(sql);
    const household = await resolveHousehold(sql, userId);

    // Longest pattern first — same deterministic order as upload.js, so a
    // backfill and a re-upload can never categorize the same merchant
    // differently.
    const rules = await sql`
      SELECT pattern, category FROM budget_category_rules
       WHERE household_id = ${household.id}
       ORDER BY length(pattern) DESC, pattern ASC
    `;
    const rows = await sql`
      SELECT id, merchant_clean, amount_cents
        FROM budget_transactions
       WHERE household_id = ${household.id} AND category = 'uncategorized'
    `;

    let changes = rows
      .map((r) => ({ id: r.id, category: categoryFor(r.merchant_clean, rules) }))
      .filter((c) => c.category !== "uncategorized");

    // A failure here must not cost the person what the rules just sorted.
    const done = new Set(changes.map((c) => c.id));
    const loose = rows.filter((r) => !done.has(r.id));
    let aiError = null;
    if (loose.length && configured()) {
      const usage = newUsage();
      try {
        const found = await sortMerchants(looseMerchants(loose), { usage });
        changes = changes.concat(
          loose
            .filter((r) => found.has(r.merchant_clean))
            .map((r) => ({ id: r.id, category: found.get(r.merchant_clean) }))
        );
      } catch (err) {
        aiError = err.payload?.error || "Claude is unavailable right now.";
      }
      await recordUse(sql, { userId, householdId: household.id, kind: "sort", usage });
    }

    let updated = 0;
    if (changes.length) {
      const results = await sql.transaction(
        changes.map(
          (c) => sql`
            UPDATE budget_transactions SET category = ${c.category}
             WHERE id = ${c.id} AND household_id = ${household.id}
            RETURNING id
          `
        )
      );
      updated = results.reduce((sum, r) => sum + r.length, 0);
    }

    return res
      .status(200)
      .json({ ok: true, updated, remaining: rows.length - updated, aiError });
  } catch (err) {
    console.error("Budget categorize error:", err);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};
