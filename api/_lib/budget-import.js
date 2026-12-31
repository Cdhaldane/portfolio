// What a statement's rows will become, before anything is saved. The preview,
// Claude's check and the save itself all go through prepareImport(), so they
// can never disagree about a row. NOT an endpoint itself.
//
// Trust boundary: a client sends date / description / amount plus two
// optional DECISIONS per row, countPct (does it count as spending) and
// category (from the fixed list). Everything else, the clean merchant name,
// the dedup hash, what's a duplicate, is worked out here.
//
// Dedup is household-wide and salted with household.hashScope (the owner's
// user id), NOT the uploader's, so either person can upload the same
// statement and the second one dedupes instead of double-importing.
const { listMembers } = require("./budget-household");
const { CHEQUING_MATCHERS, chequingTreatments } = require("./budget-chequing");
const { categoryFor, cleanMerchant, dedupHash, normalizeRow } = require("./budget-normalize");

/** Everything except a credit card is a bank account: money moves, not only spends. */
const isBankAccount = (kind) => kind === "chequing" || kind === "loc";

const DAY_MS = 86400000;
const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const shiftDate = (iso, days) => new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);

// Categories that say "money moved". Never borrowed from history, because the
// label without its 0% would turn a transfer into spending.
const MOVEMENT = new Set(["Transfers", "Card payment", "Payments", "Income"]);

/** Validate and identify every row. Bad rows are dropped with a reason, not fatal. */
function readRows(rawRows, hashScope, accountId) {
  const rejectedSamples = [];
  const candidates = [];
  const seenTuples = new Map();
  rawRows.forEach((raw, index) => {
    const row = normalizeRow(raw);
    if (!row.valid) {
      if (rejectedSamples.length < 5) rejectedSamples.push(row.reason);
      return;
    }
    const merchantClean = cleanMerchant(row.merchantRaw);
    // The Nth identical (date, amount, merchant) in one file is a REAL repeat
    // purchase (two same-priced coffees), so its number goes into the hash;
    // only the same file uploaded again reproduces the same (tuple, N) pairs.
    const tuple = `${row.postedDate}|${row.amountCents}|${merchantClean}`;
    const occurrence = seenTuples.get(tuple) || 0;
    seenTuples.set(tuple, occurrence + 1);
    candidates.push({
      ...row,
      index,
      merchantClean,
      hash: dedupHash(hashScope, accountId, row.postedDate, row.amountCents, merchantClean, occurrence),
    });
  });
  return { candidates, rejectedCount: rawRows.length - candidates.length, rejectedSamples };
}

// "TIM HORTONS 0123 TORONTO" and "TIM HORTONS" start the same way.
const sameStart = (a, b) => a.slice(0, 5) === b.slice(0, 5);

/**
 * New rows that look like one already saved in the same account: the same
 * amount on the same day, or within three days under a similar name. That is
 * what a CSV and a PDF of the same month look like side by side. Rows this upload already matches
 * exactly are spoken for, and one saved row can only explain one new row.
 */
function findLookalikes(rows, stored, accountId, uploadHashes) {
  const out = new Map();
  const free = stored.filter((s) => s.account_id === accountId && !uploadHashes.has(s.dedup_hash));
  for (const row of rows) {
    const at = free.findIndex(
      (s) =>
        s.amount_cents === row.amountCents &&
        (s.posted_date === row.postedDate ||
          (sameStart(s.merchant_clean, row.merchantClean) &&
            Math.abs(dayNumber(s.posted_date) - dayNumber(row.postedDate)) <= 3))
    );
    if (at < 0) continue;
    const [hit] = free.splice(at, 1);
    out.set(row.index, { date: hit.posted_date, merchant: hit.merchant_clean });
  }
  return out;
}

/**
 * The same statement, already saved in ANOTHER account: the dedup hash is per
 * account, so nothing else notices a file that once went to the wrong place.
 * One shared row proves nothing (two people, one price); most of them do.
 */
function findCopy(rows, stored, accountId) {
  const others = new Map(); // account id -> { account, left: Map key -> count, rows }
  const keyOf = (date, cents, merchant) => `${date}|${cents}|${merchant}`;
  for (const s of stored) {
    if (s.account_id === accountId) continue;
    if (!others.has(s.account_id)) others.set(s.account_id, { account: s.account_label, left: new Map(), rows: 0 });
    const { left } = others.get(s.account_id);
    const key = keyOf(s.posted_date, s.amount_cents, s.merchant_clean);
    left.set(key, (left.get(key) || 0) + 1);
  }
  let best = null;
  for (const other of others.values()) {
    for (const row of rows) {
      const key = keyOf(row.postedDate, row.amountCents, row.merchantClean);
      const n = other.left.get(key) || 0;
      if (!n) continue;
      other.left.set(key, n - 1);
      other.rows += 1;
    }
    if (other.rows >= 3 && other.rows * 2 >= rows.length && other.rows > (best?.rows || 0)) best = other;
  }
  return best && { account: best.account, rows: best.rows };
}

/** Where the other half of a transfer or payment is already saved, if it is. */
function findOtherSides(rows, stored, accountId) {
  const out = new Map();
  const free = stored.filter((s) => s.account_id !== accountId);
  for (const row of rows) {
    if (!(row.countPct === 0 || row.amountCents < 0)) continue;
    const at = free.findIndex(
      (s) =>
        s.amount_cents === -row.amountCents &&
        Math.abs(dayNumber(s.posted_date) - dayNumber(row.postedDate)) <= 5
    );
    if (at < 0) continue;
    const [hit] = free.splice(at, 1);
    out.set(row.index, { account: hit.account_label, date: hit.posted_date });
  }
  return out;
}

/**
 * @param {{ id: number|null, kind: string }} account id null = not added yet
 * @returns rows (unique, each with isNew), toInsert, and the counts
 */
async function prepareImport(sql, household, account, rawRows) {
  const isBank = isBankAccount(account.kind);
  const { candidates, rejectedCount, rejectedSamples } = readRows(
    rawRows,
    household.hashScope,
    account.id ?? 0
  );

  // Hashes are unique within one upload already (the occurrence number sees
  // to that); this only guards against a future change breaking it.
  const seen = new Set();
  const unique = candidates.filter((r) => !seen.has(r.hash) && seen.add(r.hash));
  const hashes = unique.map((r) => r.hash);
  const names = [...new Set(unique.map((r) => r.merchantClean))];
  const dates = unique.map((r) => r.postedDate).sort();

  const [rules, bills, members, history, known, stored] = await Promise.all([
    // Longest pattern first so the most specific rule wins every time
    // ("UBER EATS" beats "UBER"); categorize.js uses the same order.
    sql`
      SELECT pattern, category FROM budget_category_rules
       WHERE household_id = ${household.id}
       ORDER BY length(pattern) DESC, pattern ASC
    `,
    // A bank statement needs the declared bills, to spot debits the dashboard
    // already counts from the Income & bills tab.
    isBank
      ? sql`
          SELECT id, label, category, amount_cents, due_day, start_month, end_month, on_card
            FROM budget_recurring WHERE household_id = ${household.id}
        `
      : [],
    isBank ? listMembers(sql, household.id) : [],
    // How this exact merchant was filed before: once sorted, always sorted.
    unique.length
      ? sql`
          SELECT merchant_clean, category, COUNT(*)::int AS n
            FROM budget_transactions
           WHERE household_id = ${household.id}
             AND merchant_clean = ANY(${names}) AND category <> 'uncategorized'
           GROUP BY 1, 2 ORDER BY 3 DESC
        `
      : [],
    unique.length
      ? sql`
          SELECT dedup_hash FROM budget_transactions
           WHERE household_id = ${household.id} AND dedup_hash = ANY(${hashes})
        `
      : [],
    unique.length
      ? sql`
          SELECT t.account_id, a.label AS account_label, t.merchant_clean, t.amount_cents,
                 to_char(t.posted_date, 'YYYY-MM-DD') AS posted_date, t.dedup_hash
            FROM budget_transactions t JOIN budget_accounts a ON a.id = t.account_id
           WHERE t.household_id = ${household.id}
             AND t.posted_date BETWEEN ${shiftDate(dates[0], -7)} AND ${shiftDate(dates[dates.length - 1], 7)}
        `
      : [],
  ]);

  const filedBefore = new Map();
  for (const h of history) {
    if (!filedBefore.has(h.merchant_clean) && !MOVEMENT.has(h.category)) {
      filedBefore.set(h.merchant_clean, h.category);
    }
  }
  const memberNames = members
    .filter((m) => !m.removed_at && m.display_name)
    .map((m) => m.display_name);
  const treatments = isBank ? chequingTreatments(unique, bills, memberNames) : null;
  const knownHashes = new Set(known.map((k) => k.dedup_hash));

  const rows = unique.map((row, i) => {
    const treatment = treatments ? treatments[i] : null;
    let category = row.category;
    if (!category) {
      // A matched bill, or a transfer rule, names the category; otherwise the
      // person's own rules, the bank rules, the built-in merchants, and last
      // how this merchant was filed before.
      category =
        treatment?.category && (treatment.billMatch || treatment.countPct === 0)
          ? treatment.category
          : categoryFor(row.merchantClean, rules, isBank ? CHEQUING_MATCHERS : []);
      if (category === "uncategorized") category = filedBefore.get(row.merchantClean) || category;
    }
    return {
      ...row,
      category,
      // The confirmed choice wins; with none sent, our own suggestion, never
      // a bare 100, so a client bug can't bring the double counting back.
      countPct: row.countPct != null ? row.countPct : treatment ? treatment.countPct : 100,
      treatment,
      isNew: !knownHashes.has(row.hash),
    };
  });

  const toInsert = rows.filter((r) => r.isNew);
  const lookalikes = findLookalikes(toInsert, stored, account.id, new Set(hashes));
  const otherSides = findOtherSides(toInsert, stored, account.id);
  for (const row of toInsert) {
    row.lookalike = lookalikes.get(row.index) || null;
    row.otherSide = otherSides.get(row.index) || null;
  }

  return {
    isBank,
    rows,
    toInsert,
    duplicateCount: candidates.length - toInsert.length,
    rejectedCount,
    rejectedSamples,
    copyOf: findCopy(toInsert, stored, account.id),
    uncategorizedCount: toInsert.filter((r) => r.category === "uncategorized").length,
  };
}

/** One prepared row as the browser (and Claude's check) sees it. */
const publicRow = (r) => ({
  index: r.index,
  postedDate: r.postedDate,
  merchantClean: r.merchantClean,
  amountCents: r.amountCents,
  category: r.category,
  countPct: r.countPct,
  reason: r.treatment?.reason || null,
  guess: r.treatment?.billMatch?.confidence === "likely",
  lookalike: r.lookalike || null,
  otherSide: r.otherSide || null,
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** What the statement said about itself, with anything malformed dropped. */
function readStatement(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const date = (v) => {
    if (!ISO_DATE.test(String(v))) return null;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
  };
  return {
    start: date(s.start),
    end: date(s.end),
    last4: /^\d{4}$/.test(String(s.last4)) ? String(s.last4) : null,
    checksOk: typeof s.checksOk === "boolean" ? s.checksOk : null,
  };
}

module.exports = {
  findCopy,
  findLookalikes,
  findOtherSides,
  isBankAccount,
  prepareImport,
  publicRow,
  readRows,
  readStatement,
};
