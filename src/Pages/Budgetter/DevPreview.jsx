import { useEffect } from "react";
import { SessionContext } from "./session";
import Budgetter from "./Budgetter";

/*
 * /budgetter-preview — DEVELOPMENT ONLY (the route is mounted behind a
 * NODE_ENV check in App.js, so this chunk never ships to production).
 *
 * The real page with a made-up session and a made-up server, so the design can
 * be looked at in both themes without signing in and without a database.
 * Nothing in here is anybody's real money.
 */

const MONTHS = [
  "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01",
  "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07",
];

// Seeded-ish variety without Math.random: amounts derived from indices.
const CATS = {
  Groceries: [52000, 61000, 58000, 63000, 71000, 54000, 56000, 60000, 62000, 59000, 64000, 61200],
  Dining: [21000, 26000, 31000, 24000, 38000, 19000, 22000, 27000, 25000, 30000, 33000, 46500],
  Shopping: [18000, 9000, 22000, 35000, 62000, 8000, 12000, 15000, 21000, 17000, 26000, 19800],
  Transport: [14000, 15500, 13000, 16000, 12000, 15000, 14500, 13800, 15200, 14100, 12600, 12561],
  Entertainment: [4000, 6500, 3000, 5500, 9000, 2500, 4800, 3900, 6100, 4400, 5200, 678],
  Health: [11000, 4000, 9000, 6000, 5000, 12000, 3000, 7500, 8200, 4600, 9100, 13797],
  Bills: [12677, 12677, 12677, 12677, 12677, 12677, 12677, 12677, 12677, 12677, 12677, 12677],
  uncategorized: [0, 0, 3000, 0, 8000, 0, 0, 2500, 0, 0, 4200, 31900],
};

// Two mock members so the Household/You/Sam scope pills and the per-person
// card are all exercised: rows are split per card owner exactly like the
// real summary (one row per member per month+category).
const YOU = "user_preview";
const PARTNER = "user_partner";
const MOCK_MEMBERS = [
  { userId: YOU, displayName: null, role: "owner", isYou: true, removedAt: null },
  { userId: PARTNER, displayName: "Sam", role: "member", isYou: false, removedAt: null },
];

const months = [];
Object.entries(CATS).forEach(([category, amounts], c) => {
  amounts.forEach((cents, i) => {
    if (cents > 0) {
      const tx = Math.max(1, Math.round(cents / 4000));
      const yourShare = [0.8, 0.55, 0.4, 0.7, 0.5, 0.65, 0.5, 0.6][c % 8];
      const yours = Math.round(cents * yourShare);
      const yourTx = Math.min(tx, Math.max(1, Math.round(tx * yourShare)));
      if (yours > 0) {
        months.push({
          month: MONTHS[i],
          category,
          member_user_id: YOU,
          spend_cents: yours,
          tx_count: yourTx,
        });
      }
      if (cents - yours > 0) {
        months.push({
          month: MONTHS[i],
          category,
          member_user_id: PARTNER,
          spend_cents: cents - yours,
          // never manufacture a phantom transaction — 0 is honest here
          tx_count: Math.max(0, tx - yourTx),
        });
      }
    }
  });
});

const merchants = [];
// mineShare: 1 = all on your cards, 0 = all on Sam's, else split into one
// row per owner (the real summary's shape).
const pushMerchant = (month, merchant_clean, spend_cents, tx_count, mineShare) => {
  const yours = Math.round(spend_cents * mineShare);
  const yourTx = Math.min(tx_count, Math.round(tx_count * mineShare));
  if (yours > 0) {
    merchants.push({
      month,
      merchant_clean,
      member_user_id: YOU,
      spend_cents: yours,
      tx_count: Math.max(1, yourTx),
    });
  }
  if (spend_cents - yours > 0) {
    merchants.push({
      month,
      merchant_clean,
      member_user_id: PARTNER,
      spend_cents: spend_cents - yours,
      tx_count: Math.max(0, tx_count - yourTx),
    });
  }
};
MONTHS.forEach((month, i) => {
  pushMerchant(month, "FRESHCO", 32000 + (i % 4) * 2500, 4, 0.5);
  pushMerchant(month, "AMZN MKTP CA", 9000 + (i % 3) * 900, 3, 1);
  pushMerchant(month, "MCDONALD'S", 5400 + (i % 5) * 700, 3, 0.67);
  pushMerchant(month, "AYLMER ESSO", 12000 + (i % 2) * 1400, 2, 0);
  if (i >= 9) {
    // Stable last-3-months charge — should trip the subscription detector
    // (yours, so it shows in both your scope and household).
    pushMerchant(month, "CRUNCHYROLL", 1149, 1, 1);
  }
  if (i === 11) {
    pushMerchant(month, "OLYMPIA RESTAURANT", 24301, 1, 1);
    pushMerchant(month, "SHOPPERS DRUG MART", 13797, 3, 0.33);
  }
});

const MOCK_SUMMARY = {
  configured: true,
  months,
  merchants,
  budgets: [
    { category: "Dining", monthly_cents: 40000 },
    { category: "Groceries", monthly_cents: 70000 },
    { category: "Shopping", monthly_cents: 25000 },
  ],
  recurring: [
    { id: 1, label: "Mortgage", category: "Housing", amount_cents: 185000, due_day: 1, start_month: "2025-08", end_month: null, member_user_id: null },
    { id: 2, label: "Car insurance", category: "Bills", amount_cents: 22000, due_day: 15, start_month: "2025-08", end_month: null, member_user_id: YOU },
    { id: 3, label: "Hydro", category: "Bills", amount_cents: 11850, due_day: 22, start_month: "2025-08", end_month: null, member_user_id: null },
    { id: 4, label: "Netflix", category: "Subscriptions", amount_cents: 2099, due_day: 8, start_month: "2026-01", end_month: null, on_card: true, member_user_id: null },
  ],
  income: [
    { id: 1, label: "Paycheque", amount_cents: 90000, cadence: "weekly", start_month: "2025-08", end_month: null, member_user_id: YOU },
    { id: 2, label: "Sam's paycheque", amount_cents: 105000, cadence: "biweekly", start_month: "2025-08", end_month: null, member_user_id: PARTNER },
    { id: 3, label: "Side projects", amount_cents: 25000, cadence: "monthly", start_month: "2025-08", end_month: null, member_user_id: YOU },
  ],
  accounts: [
    { id: 1, label: "Amex Gold", bank: "amex", kind: "card", shared: false, last4: "4321", last_tx_date: "2026-07-17", tx_count: 412 },
    { id: 2, label: "Triangle MC", bank: "triangle", kind: "card", shared: false, last4: null, last_tx_date: "2026-05-12", tx_count: 96 },
  ],
  uncategorizedCount: 7,
};

// Two saved plans, so the Afford tab can compare them.
const MOCK_PLANS = [
  {
    id: 1,
    label: "Used RAV4",
    price_cents: 2800000,
    tax_bps: 1300,
    down_cents: 500000,
    trade_in_cents: 200000,
    apr_bps: 690,
    term_months: 60,
    insurance_cents: 15000,
    fuel_cents: 20000,
    maintenance_cents: 7500,
    start_month: "2026-09",
    created_at: "2026-07-20T12:00:00Z",
  },
  {
    id: 2,
    label: "New Civic",
    price_cents: 3400000,
    tax_bps: 1300,
    down_cents: 300000,
    trade_in_cents: 0,
    apr_bps: 499,
    term_months: 84,
    insurance_cents: 18000,
    fuel_cents: 16000,
    maintenance_cents: 5000,
    start_month: "2026-09",
    created_at: "2026-07-21T12:00:00Z",
  },
];

const HOUSEHOLD = {
  configured: true,
  household: { id: 1, name: "Preview household", role: "owner", isOwner: true },
  you: { userId: YOU },
  members: MOCK_MEMBERS,
  invites: [],
  accounts: MOCK_SUMMARY.accounts.map((a, i) => ({ ...a, memberUserId: i ? PARTNER : YOU })),
  latestMonth: "2026-07",
  spendByMember: [
    { userId: YOU, latestCents: 121000, windowCents: 1300000 },
    { userId: PARTNER, latestCents: 82000, windowCents: 900000 },
  ],
};

const ACCOUNTS = MOCK_SUMMARY.accounts.map((a, i) => ({
  ...a,
  member_user_id: i ? PARTNER : YOU,
  first_date: "2025-08-02",
  last_date: a.last_tx_date,
}));

const SAMPLES = {
  Groceries: [["FRESHCO", 6423], ["FRESHCO", 8817], ["COSTCO", 14290], ["FARM BOY", 3170]],
  Dining: [["MCDONALD'S", 1231], ["OSMOW'S", 2710], ["CORA", 5818], ["MOFER COFFEE", 1440]],
  Shopping: [["AMZN MKTP CA", 1819], ["WINNERS", 2823], ["DOLLARAMA", 424]],
  Bills: [["BELL CANADA", 8722], ["FREEDOM MOBILE", 3955]],
  uncategorized: [["OCEANPAYMENT*SHOP", 18780], ["HTSP-* PETERBOROUGH", 122], ["SP UNION KINGDOM", 13100]],
};

const IMPORTS = [
  { id: 11, account_id: 1, filename: "2026-07-17.pdf", rows: 39, first_date: "2026-06-18", last_date: "2026-07-17" },
  { id: 10, account_id: 1, filename: "2026-06-17.pdf", rows: 31, first_date: "2026-05-18", last_date: "2026-06-17" },
  { id: 9, account_id: 2, filename: "2026-05-04-Triangle.pdf", rows: 12, first_date: "2026-04-05", last_date: "2026-05-04" },
];

const PEOPLE = {
  household: { name: "Preview household", canShare: true },
  people: [
    { id: YOU, name: "Preview", email: "preview@example.com", isYou: true, status: "in", lastSignIn: "2026-07-20T12:00:00Z", sharesYours: true, canCancel: false },
    { id: PARTNER, name: "Sam", email: "sam@example.com", isYou: false, status: "in", lastSignIn: "2026-07-18T12:00:00Z", sharesYours: true, canCancel: false },
    { id: "user_new", name: "Robin", email: "robin@example.com", isYou: false, status: "invited", lastSignIn: null, sharesYours: false, canCancel: true },
  ],
};

// A handful of plausible charges for whatever category and month was asked for.
const transactions = (params) => {
  const category = params.get("category") || "Groceries";
  const month = params.get("month") || "2026-07";
  return (SAMPLES[category] || [["SAMPLE CHARGE", 4200]]).map(([merchant, cents], i) => ({
    id: i + 1,
    posted_date: `${month}-${String(3 + i * 6).padStart(2, "0")}`,
    merchant_clean: merchant,
    amount_cents: cents,
    category,
    account_label: "Amex Gold",
    account_shared: false,
    member_user_id: YOU,
    // Split and left-out rows, to see how both look.
    count_pct: i === 1 ? 50 : i === 2 ? 0 : 100,
  }));
};

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Answers like the server would; changes succeed and are forgotten. */
export async function mockApi(path, { method = "GET", body } = {}) {
  const ok = (data) => ({ res: { ok: true, status: 200 }, data: { configured: true, ok: true, ...data } });
  const url = new URL(path, "http://preview");
  const sent = body ? JSON.parse(body) : {};
  switch (url.pathname.split("/").pop()) {
    case "summary":
      return ok(MOCK_SUMMARY);
    case "plans":
      return ok({ plans: MOCK_PLANS });
    case "household":
      return ok(HOUSEHOLD);
    case "income":
      return ok({ income: MOCK_SUMMARY.income });
    case "recurring":
      return ok({ recurring: MOCK_SUMMARY.recurring });
    case "transactions":
      if (method !== "GET") return ok({});
      return ok(
        url.searchParams.get("offset") > 0
          ? { transactions: [] }
          : { transactions: transactions(url.searchParams), months: [...MONTHS].reverse() }
      );
    case "people":
      return ok(method === "GET" ? PEOPLE : { emailed: true });
    case "accounts":
      return method === "POST"
        ? ok({ account: { ...sent, id: 90, member_user_id: sent.memberUserId } })
        : ok({ accounts: ACCOUNTS });
    case "upload":
      if (method === "GET") return ok({ imports: IMPORTS });
      if (method === "DELETE") return ok({});
      if (sent.commit) return ok({ batchId: 1, insertedCount: sent.rows.length, duplicateCount: 0 });
      return ok({
        newCount: sent.rows.length,
        duplicateCount: 0,
        rows: sent.rows.map((r, index) => ({
          index,
          postedDate: r.postedDate,
          merchantClean: r.merchantRaw,
          amountCents: r.amountCents,
          category: index % 4 === 3 ? "uncategorized" : "Groceries",
          countPct: 100,
          reason: null,
          guess: false,
          lookalike: null,
          otherSide: null,
        })),
      });
    case "check":
      await wait(900);
      return ok({
        review: {
          account: { verdict: "right", suggestedId: null, why: "" },
          changes: sent.rows.slice(3, 4).map(() => ({ index: 3, category: "Shopping", why: "an online shop" })),
          problems: [],
          summary: "Everything adds up. One row got a category.",
        },
      });
    case "ask":
      if (method === "GET") return ok({ monthCents: 14 });
      await wait(900);
      return ok({ answer: "This is the preview, so nobody looked anything up.\n\n- **Groceries**: $612.00\n- **Dining**: $465.00" });
    default:
      return ok({});
  }
}

const SESSION = {
  user: { id: YOU, name: "Preview", email: "preview@example.com", isAdmin: true },
  api: mockApi,
  signOut: () => {},
};

const DevPreview = () => {
  // ?theme=dark|light forces the theme without touching localStorage.
  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).get("theme");
    if (forced === "dark" || forced === "light") {
      document.documentElement.setAttribute("data-theme", forced);
    }
  }, []);

  return (
    <SessionContext.Provider value={SESSION}>
      <Budgetter />
    </SessionContext.Provider>
  );
};

export default DevPreview;
