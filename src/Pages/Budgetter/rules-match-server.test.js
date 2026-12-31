/** @jest-environment node */
import { CATEGORIES } from "./categories";
import { fixedForMonth, incomeForMonth } from "./format";
import { rowsFor } from "./members";

/*
 * Some rules exist twice: here for the dashboard, and in api/_lib for the
 * answers Claude gives. These hold the two together, so "how much did we save
 * in October" can't get a different number than the page shows.
 */
const { CATEGORIES: serverCategories } = require("../../../api/_lib/budget-normalize");
const { monthMath } = require("../../../api/_lib/budget-ask");

const people = [{ id: "a", name: "Alex" }, { id: "r", name: "Robin" }];
const bill = (amount_cents, more) => ({
  amount_cents, category: "Bills", start_month: "2026-01", end_month: null, on_card: false, member_user_id: null, ...more,
});
const bills = [
  bill(100001),
  bill(5001, { member_user_id: "a" }),
  bill(7000, { member_user_id: "r" }),
  bill(9900, { on_card: true }),
  bill(4000, { end_month: "2026-05" }),
  bill(3000, { start_month: "2026-09" }),
];
const income = [
  { amount_cents: 90001, cadence: "weekly", start_month: "2026-01", end_month: null, member_user_id: "a" },
  { amount_cents: 105000, cadence: "biweekly", start_month: "2026-02", end_month: null, member_user_id: "r" },
  { amount_cents: 25000, cadence: "semimonthly", start_month: "2026-01", end_month: "2026-06", member_user_id: "a" },
];
const accounts = [
  { id: 1, shared: false, owner_id: "a" },
  { id: 2, shared: false, owner_id: "r" },
  { id: 3, shared: true, owner_id: "a" },
];
const ledger = [
  { date: "2026-05-02", account_id: 1, amount_cents: 1000, count_pct: 100, category: "Dining" },
  { date: "2026-05-03", account_id: 2, amount_cents: 4000, count_pct: 50, category: "Dining" },
  { date: "2026-05-04", account_id: 3, amount_cents: 5000, count_pct: 100, category: "Bills" },
  { date: "2026-05-05", account_id: 1, amount_cents: 9999, count_pct: 0, category: "Transfers" },
];

/** What the dashboard does for one person (or everyone, with none). */
const dashboard = (month, person) => {
  const mine = !person
    ? bills
    : bills
        .filter((b) => !b.member_user_id || b.member_user_id === person)
        .map((b) => (b.member_user_id ? b : { ...b, amount_cents: Math.round(b.amount_cents / people.length) }));
  const summary = ledger
    .filter((t) => t.date.startsWith(month))
    .map((t) => {
      const account = accounts.find((a) => a.id === t.account_id);
      return {
        member_user_id: account.shared ? null : account.owner_id,
        spend_cents: Math.round((t.amount_cents * t.count_pct) / 100),
      };
    });
  return {
    statements: rowsFor(summary, person, people.length).reduce((sum, r) => sum + r.spend_cents, 0),
    bills: fixedForMonth(mine, month),
    income: incomeForMonth(person ? income.filter((s) => s.member_user_id === person) : income, month),
  };
};

test("the categories are the same list", () => {
  expect(serverCategories).toEqual(CATEGORIES);
});

test.each(["2026-01", "2026-05", "2026-06", "2026-12"])("%s adds up the same on both sides", (month) => {
  for (const person of [null, ...people]) {
    const { statements, bills: fixed, income: money } = monthMath(ledger, { people, accounts, bills, income }, month, person);
    expect({ statements, bills: fixed, income: money }).toEqual(dashboard(month, person?.id || null));
  }
});
