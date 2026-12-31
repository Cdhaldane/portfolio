// Which account does this statement belong to? Pure, so it can be tested
// without a browser. The clues, strongest first:
//   1. the last four digits of the account number are the same
//   2. the account's name says the product ("Amex Gold" for a Gold statement)
//   3. it's the only account of that bank and type, and has no number yet
// Nothing fits → a new account is drafted, filled in from the statement.
//
// Numbers beat names, and a joint statement never lands in one person's
// account or the other way round.

export const BANKS = [
  { value: "kawartha", label: "Kawartha", re: /kawartha|libro/i },
  { value: "amex", label: "Amex", re: /\bamex\b|american express/i },
  { value: "tangerine", label: "Tangerine", re: /tangerine/i },
  { value: "triangle", label: "Canadian Tire", re: /canadian tire|triangle/i },
  { value: "td", label: "TD", re: /\btd\b|toronto.dominion/i },
  { value: "other", label: "Other", re: null },
];

export const KINDS = [
  { value: "card", label: "Credit card" },
  { value: "chequing", label: "Chequing" },
  { value: "loc", label: "Line of credit" },
];

/** "Tangerine Bank" → "tangerine"; anything unknown → "other". */
export const bankFrom = (text) =>
  BANKS.find((b) => b.value === text || b.re?.test(String(text || "")))?.value || "other";

const bankLabel = (bank) => BANKS.find((b) => b.value === bank)?.label || "";

/** An account filed under "Other" can still say its bank in its name. */
const bankOf = (account) =>
  account.bank && account.bank !== "other" ? account.bank : bankFrom(account.label);

// Words that don't tell two accounts at one bank apart.
const PLAIN = new Set(
  ("card credit mastercard visa account bank chequing personal household " +
    "amex american express canadian tire triangle kawartha libro tangerine").split(" ")
);
const words = (text) =>
  String(text || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 3 && !PLAIN.has(w));

const sameProduct = (statement, account) => {
  const label = words(account.label);
  return words(statement.product).some((w) => label.includes(w));
};

/** The member whose first name is printed on the statement, if any. */
export const memberOn = (statement, members) => {
  const printed = String(statement.holder || "").toLowerCase().split(/[^a-z]+/);
  return members.find((m) => {
    const first = String(m.displayName || "").toLowerCase().split(/\s+/)[0];
    return first.length > 2 && printed.includes(first);
  });
};

/**
 * Whose is a new account? The name printed on it, else (statements carry legal
 * names) the one person who already has accounts at that bank, else yours.
 */
const ownerOf = (statement, bank, accounts, members, youUserId) => {
  const printed = memberOn(statement, members);
  if (printed) return printed.userId;
  const here = new Set(
    accounts.filter((a) => bank !== "other" && bankOf(a) === bank && !a.shared).map((a) => a.member_user_id)
  );
  return (here.size === 1 ? [...here][0] : null) || youUserId || null;
};

const draftLabel = (statement, bank) => {
  const name = bank === "other" ? String(statement.bank || "").trim() : bankLabel(bank);
  if (statement.shared) return `${name || "Joint"} household`.trim();
  if (statement.kind === "loc") return `${name} line of credit`.trim();
  if (statement.kind === "chequing") return `${name} chequing`.trim();
  const product = String(statement.product || "").trim();
  // "Triangle Mastercard" already names itself.
  if (product && bank === "triangle") return bankLabel(bank);
  return [name, product || "credit card"].filter(Boolean).join(" ");
};

/**
 * @param statement { bank, kind, product, last4, holder, shared }
 * @param accounts  saved accounts, plus drafts from this batch (id "new:…")
 * @param claimed   Map account id → last4, numbers learned earlier in this batch
 * @returns {{ accountId?, how, draft? }}
 */
export function matchAccount(statement, accounts, { members = [], youUserId, claimed = new Map() } = {}) {
  const bank = bankFrom(statement.bank);
  const kind = statement.kind || "card";
  const shared = !!statement.shared;
  const numberOf = (a) => a.last4 || claimed.get(a.id) || null;

  // "Card or bank account" has to agree even with the same four digits.
  const byNumber = accounts.filter(
    (a) =>
      statement.last4 &&
      numberOf(a) === statement.last4 &&
      (a.kind === "card") === (kind === "card") &&
      (bankOf(a) === bank || bank === "other" || bankOf(a) === "other")
  );
  if (byNumber.length === 1) return { accountId: byNumber[0].id, how: "number" };

  const alike = accounts.filter(
    (a) => bank !== "other" && bankOf(a) === bank && a.kind === kind && !!a.shared === shared
  );
  // A replaced card keeps its name and changes its number.
  const byName = alike.filter((a) => sameProduct(statement, a));
  if (byName.length === 1) return { accountId: byName[0].id, how: "name" };

  const open = alike.filter((a) => !numberOf(a) || !statement.last4);
  if (open.length === 1) {
    // "Amex Gold" isn't the home of a Cobalt statement, even as the only Amex.
    const another = words(statement.product).length > 0 && words(open[0].label).length > 0;
    if (!another) return { accountId: open[0].id, how: "only" };
  }

  // A plain CSV names nothing: don't invent an account for it.
  if (bank === "other" && !statement.last4 && !statement.bank) return { accountId: null, how: "none" };

  return {
    accountId: null,
    how: "new",
    draft: {
      id: `new:${bank}:${kind}:${statement.last4 || draftLabel(statement, bank)}`,
      isDraft: true,
      bank,
      kind,
      shared,
      label: draftLabel(statement, bank),
      last4: statement.last4 || null,
      member_user_id: ownerOf(statement, bank, accounts, members, youUserId),
    },
  };
}

export const HOW_TEXT = {
  number: "matched by its number",
  name: "matched by its name",
  only: "your only one of this kind",
  new: "new account",
  you: "picked by you",
  none: "pick an account",
};
