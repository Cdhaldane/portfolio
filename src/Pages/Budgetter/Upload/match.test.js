import { bankFrom, matchAccount, memberOn } from "./match";

// The household this was built for, with invented names and numbers.
const members = [
  { userId: "a", displayName: "Alex" },
  { userId: "r", displayName: "Robin" },
];
const account = (id, bank, kind, label, more) => ({
  id, bank, kind, label, shared: false, last4: null, member_user_id: "a", ...more,
});
const accounts = [
  account(1, "amex", "card", "Amex Gold"),
  account(2, "triangle", "card", "Canadian Tire"),
  account(3, "amex", "card", "Amex Cobalt", { member_user_id: "r" }),
  account(4, "other", "card", "Tangerine Mastercard", { member_user_id: "r" }),
  account(5, "kawartha", "chequing", "Kawartha Chequing"),
];
const match = (statement, list = accounts, more) =>
  matchAccount({ kind: "card", shared: false, ...statement }, list, { members, youUserId: "a", ...more });

test("banks are recognized by any of their names", () => {
  expect(["Tangerine Bank", "American Express", "Triangle", "kawartha", "Nobody"].map(bankFrom)).toEqual([
    "tangerine", "amex", "triangle", "kawartha", "other",
  ]);
});

test("two Amex cards are told apart by the product", () => {
  expect(match({ bank: "amex", product: "Gold Rewards", last4: "4321" })).toEqual({ accountId: 1, how: "name" });
  expect(match({ bank: "amex", product: "Cobalt", last4: "2002" })).toEqual({ accountId: 3, how: "name" });
});

test("a saved number beats everything", () => {
  const list = accounts.map((a) => (a.id === 3 ? { ...a, label: "Card", last4: "2002" } : a));
  expect(match({ bank: "amex", product: "Gold", last4: "2002" }, list)).toEqual({ accountId: 3, how: "number" });
});

test("the only account of its kind is used, even one filed under Other", () => {
  expect(match({ bank: "triangle", last4: "3003" })).toEqual({ accountId: 2, how: "only" });
  expect(match({ bank: "tangerine", last4: "4004" })).toEqual({ accountId: 4, how: "only" });
  expect(match({ bank: "kawartha", kind: "chequing", last4: "4321" })).toEqual({ accountId: 5, how: "only" });
});

test("a joint statement never lands in a personal account", () => {
  const { accountId, how, draft } = match({ bank: "kawartha", kind: "chequing", shared: true, last4: "8765" });
  expect([accountId, how]).toEqual([null, "new"]);
  expect(draft).toMatchObject({ label: "Kawartha household", shared: true, last4: "8765", kind: "chequing" });
});

test("a line of credit gets its own account", () => {
  const { draft } = match({ bank: "kawartha", kind: "loc", last4: "6006" });
  expect(draft).toMatchObject({ label: "Kawartha line of credit", kind: "loc", bank: "kawartha" });
});

test("a new account belongs to whoever is printed on it", () => {
  const { draft } = match({ bank: "tangerine", kind: "chequing", holder: "ROBIN Q SAMPLE", last4: "5005" });
  expect(draft).toMatchObject({ label: "Tangerine chequing", member_user_id: "r" });
  expect(memberOn({ holder: "SOMEBODY ELSE" }, members)).toBeUndefined();
});

test("a legal name nobody goes by: the bank says whose it is", () => {
  const { draft } = match({ bank: "tangerine", kind: "chequing", holder: "SOMEONE FORMAL", last4: "5005" });
  expect(draft.member_user_id).toBe("r"); // the Tangerine card is Robin's
  expect(match({ bank: "td", holder: "SOMEONE FORMAL", last4: "6" }).draft.member_user_id).toBe("a");
});

test("a Cobalt statement doesn't go into the Gold card just because it's the only Amex", () => {
  expect(match({ bank: "amex", product: "Cobalt", last4: "2002" }, [accounts[0]]).how).toBe("new");
});

test("files in one batch learn from each other", () => {
  // The first Kawartha statement claimed account 5 with ••4321.
  const claimed = new Map([[5, "4321"]]);
  const chequing = { bank: "kawartha", kind: "chequing" };
  expect(match({ ...chequing, last4: "4321" }, accounts, { claimed })).toEqual({ accountId: 5, how: "number" });
  expect(match({ ...chequing, last4: "9999" }, accounts, { claimed }).how).toBe("new");
});

test("a second file for a new account finds the first one's draft", () => {
  const first = match({ bank: "kawartha", kind: "loc", last4: "6006" }).draft;
  expect(match({ bank: "kawartha", kind: "loc", last4: "6006" }, [...accounts, first]).accountId).toBe(first.id);
});

test("a CSV that says nothing asks", () => {
  expect(match({ bank: null })).toEqual({ accountId: null, how: "none" });
});
