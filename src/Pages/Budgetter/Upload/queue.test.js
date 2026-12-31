import {
  blockedBy,
  canImport,
  commitBody,
  fingerprint,
  obviousMapping,
  rowsToLookAt,
  safeLines,
  statementFromCsv,
  toReview,
  toStatement,
  verdict,
} from "./queue";

const raw = (postedDate, merchantRaw, amountCents) => ({ postedDate, merchantRaw, amountCents, extra: "dropped" });
const statement = toStatement(
  {
    bank: "amex",
    kind: "card",
    last4: "4321",
    period: { startDate: "2026-11-01", endDate: "2026-11-30" },
    checks: [{ label: "New charges", ok: true, expected: 1 }],
    rows: [raw("2026-11-03", "SHOP", 1200), raw("2026-11-04", "CAFE", 500), raw("2026-11-05", "MYSTERY", 700)],
  },
  "reader"
);
const shown = (index, more) => ({
  index,
  postedDate: "2026-11-03",
  merchantClean: "SHOP",
  amountCents: 1200,
  category: "Shopping",
  countPct: 100,
  ...more,
});
const review = (more) =>
  toReview({ account: { verdict: "right", suggestedId: null }, changes: [], problems: [], summary: "", ...more });
const item = (more) => ({
  id: 1,
  name: "nov.pdf",
  status: "ready",
  statement,
  accountId: 1,
  how: "number",
  check: "done",
  edits: {},
  preview: { newCount: 2, duplicateCount: 1, rows: [shown(1), shown(2, { category: "uncategorized" })] },
  review: review(),
  ...more,
});

test("text sent to Claude has no full numbers and no address", () => {
  const lines = [
    "ALEX SAMPLE",
    "12 INVENTED STREET",
    "SOMEWHERE ON K1A 0B1",
    "Account 5446 1234 5678 9012",
    { text: "Nov  3  SHOP  $12.00" },
    "",
  ];
  expect(safeLines(lines)).toEqual(["ALEX SAMPLE", "Account ••9012", "Nov 3 SHOP $12.00"]);
});

test("a running balance that breaks is a failed check", () => {
  const out = toStatement({ rows: [raw("2026-11-03", "A", 1)], chainMismatches: [3] }, "reader");
  expect(out.checks).toEqual([{ label: "Running balance", ok: false }]);
  expect([out.start, out.end]).toEqual(["2026-11-03", "2026-11-03"]);
});

test("a labelled CSV needs no questions; an unlabelled one does", () => {
  const rows = [["2026-11-03", "SHOP", "-12.00"], ["2026-11-04", "PAY", "100.00"], ["2026-11-05", "CAFE", "-5.00"]];
  const guess = { date: 0, description: 1, amount: 2 };
  expect(obviousMapping({ hasHeader: true, guess, rows })).toEqual({ mapping: guess, flipSign: true });
  expect(obviousMapping({ hasHeader: false, guess, rows })).toBeNull();
  expect(obviousMapping({ hasHeader: true, guess: { date: 0 }, rows })).toBeNull();
});

test("a CSV's name can say the bank", () => {
  const rows = [raw("2026-11-03", "A", 1)];
  expect(statementFromCsv(rows, "tangerine_chequing-nov.csv")).toMatchObject({ bank: "tangerine", kind: "chequing" });
  expect(statementFromCsv(rows, "export.csv").bank).toBeNull();
});

test("the same statement twice has one fingerprint", () => {
  expect(fingerprint({ ...statement, source: "claude" })).toBe(fingerprint(statement));
});

test("your choice beats Claude's, which beats the app's", () => {
  const it = item({
    review: review({ changes: [{ index: 1, category: "Dining", why: "a cafe" }, { index: 2, category: "Health", why: "?" }] }),
    edits: { 2: { category: "Bills", countPct: 50 } },
  });
  const { rows, statement: sent } = commitBody(it, 7);
  expect(rows[0]).toEqual({ postedDate: "2026-11-03", merchantRaw: "SHOP", amountCents: 1200 }); // already saved
  expect(rows[1]).toMatchObject({ category: "Dining", countPct: 100 });
  expect(rows[2]).toMatchObject({ category: "Bills", countPct: 50 });
  expect(sent).toEqual({ start: "2026-11-01", end: "2026-11-30", last4: "4321", checksOk: true });
});

test("a row that's left out isn't sent", () => {
  expect(commitBody(item({ edits: { 1: { leftOut: true } } }), 7).rows).toHaveLength(2);
});

test("only the rows worth a look come first", () => {
  expect(rowsToLookAt(item()).map((r) => r.index)).toEqual([2]);
  expect(rowsToLookAt(item({ review: review({ problems: [{ rows: [1], text: "Twice?" }] }) })).map((r) => r.index)).toEqual([1, 2]);
});

test("nothing is imported into an account Claude doubts until you say so", () => {
  const doubted = item({ review: review({ account: { verdict: "wrong", suggestedId: 2, why: "" } }) });
  expect(blockedBy(doubted)).toBe("Check the account");
  expect(canImport(doubted)).toBe(false);
  expect(canImport({ ...doubted, how: "you" })).toBe(true);
});

test("each state says what it is", () => {
  expect(verdict(item())).toEqual({ tone: "ok", text: "All good" });
  expect(verdict(item({ check: "running" })).tone).toBe("busy");
  expect(canImport(item({ check: "running" }))).toBe(false);
  expect(verdict(item({ accountId: null })).text).toBe("Pick an account");
  expect(verdict(item({ preview: { newCount: 0, rows: [] } }))).toEqual({ tone: "quiet", text: "Already in" });
  expect(verdict(item({ check: "failed", review: null })).text).toBe("Not checked by Claude");
  const off = { ...statement, checks: [{ label: "Total", ok: false }] };
  expect(verdict(item({ statement: off }))).toEqual({ tone: "look", text: "1 thing to look at" });
});
