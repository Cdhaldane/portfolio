const test = require("node:test");
const assert = require("node:assert/strict");
const { findCopy, findLookalikes, findOtherSides, prepareImport, readRows, readStatement } = require("./budget-import");
const { chequingTreatments } = require("./budget-chequing");

const recent = (day) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.toISOString().slice(0, 8)}${String(day).padStart(2, "0")}`;
};
const row = (day, merchantRaw, amountCents, extra) => ({ postedDate: recent(day), merchantRaw, amountCents, ...extra });
const household = { id: 1, hashScope: "owner" };

/** Answers each query by the table it reads. */
const fakeSql = (tables = {}) => async (strings) => {
  const text = strings.join("?");
  if (/FROM budget_category_rules/.test(text)) return tables.rules || [];
  if (/FROM budget_recurring/.test(text)) return tables.bills || [];
  if (/FROM budget_household_members/.test(text)) return tables.members || [];
  if (/GROUP BY 1, 2/.test(text)) return tables.history || [];
  if (/SELECT dedup_hash/.test(text)) return tables.known || [];
  return tables.stored || [];
};

test("two identical purchases in one file are two purchases", () => {
  const { candidates } = readRows([row(3, "COFFEE", 250), row(3, "COFFEE", 250)], "owner", 1);
  assert.equal(new Set(candidates.map((c) => c.hash)).size, 2);
});

test("only a real category is taken from the browser", () => {
  const { candidates, rejectedCount } = readRows(
    [row(3, "A", 100, { category: "Dining" }), row(3, "B", 100, { category: "<script>" }), row(3, "C", 100, { category: "uncategorized" })],
    "owner",
    1
  );
  assert.deepEqual(candidates.map((c) => c.category), ["Dining", undefined]);
  assert.equal(rejectedCount, 1);
});

test("a merchant filed before is filed the same way again", async () => {
  const history = [{ merchant_clean: "ODD LITTLE SHOP", category: "Shopping", n: 3 }];
  const out = await prepareImport(fakeSql({ history }), household, { id: 1, kind: "card" }, [row(3, "ODD LITTLE SHOP", 900)]);
  assert.equal(out.rows[0].category, "Shopping");
  // …but never as a transfer: that label only makes sense with 0%.
  const moved = [{ merchant_clean: "ODD LITTLE SHOP", category: "Transfers", n: 3 }];
  const again = await prepareImport(fakeSql({ history: moved }), household, { id: 1, kind: "card" }, [row(3, "ODD LITTLE SHOP", 900)]);
  assert.equal(again.rows[0].category, "uncategorized");
});

test("a line of credit is read like a bank account, not a card", async () => {
  const rows = [row(3, "Withdrawal Transfer to (…1234)", 5000)];
  const loc = await prepareImport(fakeSql(), household, { id: 1, kind: "loc" }, rows);
  assert.equal(loc.rows[0].countPct, 0);
  const card = await prepareImport(fakeSql(), household, { id: 1, kind: "card" }, rows);
  assert.equal(card.rows[0].countPct, 100);
});

test("a choice made in the review wins over the suggestion", async () => {
  const rows = [row(3, "Withdrawal Transfer to (…1234)", 5000, { countPct: 100, category: "Other" })];
  const out = await prepareImport(fakeSql(), household, { id: 1, kind: "chequing" }, rows);
  assert.deepEqual([out.rows[0].countPct, out.rows[0].category], [100, "Other"]);
});

test("an e-transfer to somebody in the household isn't spending", () => {
  const rows = [
    { postedDate: "2026-11-03", merchantClean: "E-TRANSFER - DEBIT PAYEE: ROBIN TANGERINE", amountCents: 5000 },
    { postedDate: "2026-11-03", merchantClean: "E-TRANSFER - DEBIT PAYEE: THE PLUMBER", amountCents: 5000 },
  ];
  assert.deepEqual(chequingTreatments(rows, [], ["Robin"]).map((t) => t.countPct), [0, 100]);
});

test("the same charge under another name is pointed out once", () => {
  const stored = [{ account_id: 1, posted_date: "2026-11-03", amount_cents: 1200, merchant_clean: "TIM HORTONS", dedup_hash: "x" }];
  const rows = [
    { index: 0, postedDate: "2026-11-05", amountCents: 1200, merchantClean: "TIM HORTONS 0123 TORONTO" },
    { index: 1, postedDate: "2026-11-05", amountCents: 1200, merchantClean: "TIM HORTONS 0123 TORONTO" },
    { index: 2, postedDate: "2026-11-05", amountCents: 1200, merchantClean: "BOOKSHOP" },
  ];
  assert.deepEqual([...findLookalikes(rows, stored, 1, new Set()).keys()], [0]);
  // A row this file matches exactly is already spoken for, and other accounts don't matter.
  assert.equal(findLookalikes(rows, stored, 1, new Set(["x"])).size, 0);
  assert.equal(findLookalikes(rows, stored, 2, new Set()).size, 0);
});

test("a statement that is already in another account is noticed", () => {
  const names = ["RENT", "PHONE", "FUEL", "LUNCH"];
  const at = (account_id, account_label) =>
    names.map((merchant_clean, i) => ({ account_id, account_label, posted_date: `2026-11-0${i + 1}`, amount_cents: 100 * (i + 1), merchant_clean }));
  const rows = names.map((merchantClean, i) => ({ index: i, postedDate: `2026-11-0${i + 1}`, amountCents: 100 * (i + 1), merchantClean }));
  assert.deepEqual(findCopy(rows, at(2, "Card"), 1), { account: "Card", rows: 4 });
  assert.equal(findCopy(rows, at(1, "Here"), 1), null); // this account's own rows are ordinary duplicates
  assert.equal(findCopy(rows, at(2, "Card").slice(0, 2), 1), null); // two people, the same two prices
});

test("the other half of a card payment is found in the card", () => {
  const stored = [{ account_id: 2, account_label: "Card", posted_date: "2026-11-05", amount_cents: -9900, merchant_clean: "PAYMENT" }];
  const rows = [{ index: 0, postedDate: "2026-11-03", amountCents: 9900, countPct: 0, merchantClean: "ONLINE BILL PAYMENT" }];
  assert.equal(findOtherSides(rows, stored, 1).get(0).account, "Card");
});

test("what a statement says about itself is taken only in the right shape", () => {
  assert.deepEqual(readStatement({ start: "2026-11-07", end: "2026-02-31", last4: "12345", checksOk: "yes" }), {
    start: "2026-11-07",
    end: null,
    last4: null,
    checksOk: null,
  });
});
