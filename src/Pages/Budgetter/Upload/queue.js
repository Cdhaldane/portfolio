// The rules of the import list, without React: what a file turned into, what
// still needs a person, and what gets sent. See useImportQueue.js.
import { bankFrom } from "./match";

/** Text lines that may be sent to Claude: no full numbers, no addresses. */
export function safeLines(lines) {
  const texts = lines.map((l) => (typeof l === "string" ? l : l.text).replace(/\s+/g, " ").trim());
  const hasAmount = (t) => /\d\.\d{2}\b/.test(t);
  const isPostal = (t) => /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/.test(t) && !hasAmount(t);
  return texts
    .filter((t, i) => {
      if (!t) return false;
      if (isPostal(t)) return false;
      // The street is printed right above the postal code.
      return !(isPostal(texts[i + 1] || "") && !hasAmount(t));
    })
    .map((t) =>
      t.replace(
        /\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,4}\b|\b\d{4}[ -]\d{6}[ -]\d{5}\b|\d{7,}/g,
        (m) => `••${m.replace(/\D/g, "").slice(-4)}`
      )
    );
}

const onlyRow = ({ postedDate, merchantRaw, amountCents }) => ({ postedDate, merchantRaw, amountCents });

const span = (rows) => {
  const dates = rows.map((r) => r.postedDate).sort();
  return { start: dates[0], end: dates[dates.length - 1] };
};

/** One shape for a statement, whichever way it was read. */
export function toStatement(parsed, source) {
  const rows = parsed.rows.map(onlyRow);
  const seen = span(rows);
  const checks = (parsed.checks || []).map(({ label, ok }) => ({ label, ok }));
  if (parsed.chainMismatches) {
    checks.push({ label: "Running balance", ok: parsed.chainMismatches.length === 0 });
  }
  return {
    source,
    bank: parsed.bank || null,
    kind: parsed.kind || "card",
    product: parsed.product || null,
    last4: parsed.last4 || null,
    holder: parsed.holder || null,
    shared: !!parsed.shared,
    start: parsed.period?.startDate || parsed.startDate || seen.start,
    end: parsed.period?.endDate || parsed.endDate || seen.end,
    checks,
    rows,
  };
}

/**
 * Columns a CSV's own headings make obvious, or null when a person has to say.
 * Exports disagree about signs; spending is most of any statement, so when
 * most amounts are negative the file means "negative = money out".
 */
export function obviousMapping({ hasHeader, guess, rows }) {
  const amounts = guess.amount != null || (guess.debit != null && guess.credit != null);
  if (!hasHeader || guess.date == null || guess.description == null || !amounts) return null;
  const mapping =
    guess.amount != null
      ? { date: guess.date, description: guess.description, amount: guess.amount }
      : { date: guess.date, description: guess.description, debit: guess.debit, credit: guess.credit };
  return { mapping, flipSign: guess.amount != null && mostlyNegative(rows, guess.amount) };
}

export function mostlyNegative(rows, column) {
  let below = 0;
  let above = 0;
  for (const cells of rows) {
    const text = String(cells[column] ?? "").trim();
    if (!/\d/.test(text)) continue;
    if (/^[-(]/.test(text) || text.endsWith("-")) below += 1;
    else above += 1;
  }
  return below > above;
}

/** A CSV says nothing about itself, but its file name often does. */
export const statementFromCsv = (rows, fileName) => {
  const bank = bankFrom(fileName.replace(/[_-]+/g, " "));
  return toStatement(
    { rows, bank: bank === "other" ? null : bank, kind: /chequing|savings/i.test(fileName) ? "chequing" : "card" },
    "csv"
  );
};

/** The same statement downloaded twice reads exactly the same. */
export const fingerprint = (s) =>
  JSON.stringify([s.bank, s.kind, s.last4, s.rows.map((r) => [r.postedDate, r.amountCents, r.merchantRaw])]);

// ---------------------------------------------------------------------------
// Rows as they will be saved: your choice, else Claude's, else the app's.

export function finalRow(item, row) {
  const claude = item.review?.byRow?.get(row.index);
  const mine = item.edits?.[row.index];
  return {
    ...row,
    category: mine?.category ?? claude?.category ?? row.category,
    countPct: mine?.countPct ?? claude?.countPct ?? row.countPct,
    leftOut: mine?.leftOut ?? false,
    claude: claude || null,
  };
}

export const finalRows = (item) => (item.preview?.rows || []).map((r) => finalRow(item, r));

/** Rows worth showing before the full list. */
export function rowsToLookAt(item) {
  const flagged = new Set((item.review?.problems || []).flatMap((p) => p.rows));
  return finalRows(item).filter(
    (r) => r.claude || flagged.has(r.index) || r.lookalike || r.guess || r.category === "uncategorized"
  );
}

/** Accounts disagree, columns unknown, no account: a person has to decide. */
export function blockedBy(item) {
  if (item.status === "columns") return "Match the columns";
  if (item.status !== "ready") return null;
  if (!item.accountId) return "Pick an account";
  if (item.preview?.copyOf && !item.sure) return "Already in another account";
  if (item.review?.account?.verdict === "wrong" && item.how !== "you") return "Check the account";
  return null;
}

export const hasNew = (item) => (item.preview?.newCount || 0) > 0;

export const canImport = (item) =>
  item.status === "ready" && item.check !== "running" && hasNew(item) && !blockedBy(item);

/** How a row in the list is doing, in a word or two. tone: ok | look | bad | busy | quiet */
export function verdict(item) {
  const blocked = blockedBy(item);
  if (item.status === "reading") return { tone: "busy", text: item.note || "Reading…" };
  if (item.status === "error") return { tone: "bad", text: "Couldn't read it" };
  if (item.status === "twin") return { tone: "quiet", text: "Same as another file" };
  if (item.status === "saving") return { tone: "busy", text: "Saving…" };
  if (item.status === "saved") return { tone: "ok", text: `Saved ${item.result.insertedCount}` };
  if (blocked) return { tone: "look", text: blocked };
  if (!item.preview) return { tone: "busy", text: "Looking for duplicates…" };
  if (!hasNew(item)) return { tone: "quiet", text: "Already in" };
  if (item.check === "running") return { tone: "busy", text: "Claude is checking…" };
  const bad = item.statement.checks.some((c) => !c.ok);
  const count = (item.review?.problems.length || 0) + (bad ? 1 : 0) + finalRows(item).filter((r) => r.lookalike).length;
  if (count) return { tone: "look", text: count === 1 ? "1 thing to look at" : `${count} things to look at` };
  if (item.check === "failed") return { tone: "quiet", text: "Not checked by Claude" };
  return { tone: "ok", text: "All good" };
}

/** The body of the request that saves one statement. */
export function commitBody(item, accountId) {
  const byIndex = new Map(finalRows(item).map((r) => [r.index, r]));
  const { start, end, last4, checks, rows } = item.statement;
  return {
    accountId,
    filename: item.name,
    commit: true,
    statement: { start, end, last4, checksOk: checks.length ? checks.every((c) => c.ok) : null },
    rows: rows.flatMap((row, index) => {
      const final = byIndex.get(index);
      if (!final) return [row]; // already saved, or past the preview: the server decides
      if (final.leftOut) return [];
      return [{ ...row, countPct: final.countPct, category: final.category }];
    }),
  };
}

/** Claude's answer, indexed by row. */
export const toReview = (review) =>
  review && { ...review, byRow: new Map(review.changes.map((c) => [c.index, c])) };
