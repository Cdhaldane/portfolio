/*
 * Geo's rules, with nothing to draw: what a question is, how a round is
 * scored, which ten places make up a day, and what Training asks next.
 * Pure functions over plain data, so the node suite can pin them down
 * (core/game.test.mjs) and the page only has to render the result.
 */

export const TRIES = 3;
/** Points by the try that landed: first, second, third. A miss scores 0. */
export const POINTS = [3, 2, 1];
export const DAILY_LENGTH = 10;
export const DAILY_CAPITALS = 4;
/** The day of Daily #1. */
export const EPOCH = "2026-12-17";
/** A box this high counts as learned. */
export const MASTERED = 3;
const TOP_BOX = 5;

/* --------------------------------------------------------------- randomness -- */

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator, the same sequence on every device. */
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled(list, rand) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* -------------------------------------------------------------------- days -- */

const pad = (n) => String(n).padStart(2, "0");

/** The player's own calendar day, "YYYY-MM-DD". */
export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const dayIndex = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/** Daily number: 1 on EPOCH, 2 the day after. */
export const dayNumber = (key) => dayIndex(key) - dayIndex(EPOCH) + 1;

export function shiftDay(key, days) {
  const d = new Date(dayIndex(key) * 86400000 + days * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function msUntilTomorrow(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** 3725000 → "1:02:05"; under an hour → "2:05". */
export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/* --------------------------------------------------------------- questions -- */

/** A question is { kind: "country" | "capital", id }. Either way the answer is a country to click. */
export const questionKey = (q) => `${q.kind === "capital" ? "k" : "c"}:${q.id}`;

/**
 * The day's ten. Days are dealt from a shuffled deck of every country, a fresh
 * deck each cycle, so nothing repeats until the deck runs out (about 19 days).
 * Four of the ten ask by capital.
 */
export function dailyQuestions(key, ids) {
  const sorted = ids.slice().sort();
  const perCycle = Math.floor(sorted.length / DAILY_LENGTH);
  const n = dayNumber(key) - 1;
  const cycle = Math.floor(n / perCycle);
  const slot = n - cycle * perCycle;
  const deck = shuffled(sorted, seeded(hashString(`geo-cycle:${cycle}`)));
  const picked = deck.slice(slot * DAILY_LENGTH, (slot + 1) * DAILY_LENGTH);
  const order = shuffled(
    picked.map((_, i) => i),
    seeded(hashString(`geo-day:${key}`)),
  );
  const capitals = new Set(order.slice(0, DAILY_CAPITALS));
  return picked.map((id, i) => ({ kind: capitals.has(i) ? "capital" : "country", id }));
}

/** Training's pool for a deck ("countries" | "capitals" | "mixed") over a list of country ids. */
export function trainingPool(deck, ids) {
  const out = [];
  for (const id of ids) {
    if (deck !== "capitals") out.push({ kind: "country", id });
    if (deck !== "countries") out.push({ kind: "capital", id });
  }
  return out;
}

/* ------------------------------------------------------------------ rounds -- */

/** One question in play. `picks` are the wrong countries clicked so far. */
export const startRound = (question) => ({ question, picks: [], status: "asking" });

/**
 * Click a country. Returns { round, outcome }:
 *   "correct"  the answer            "wrong"   a miss with tries left
 *   "out"      the last try missed   "repeat"  already tried, costs nothing
 *   "closed"   the round was over
 */
export function guess(round, id) {
  if (round.status !== "asking") return { round, outcome: "closed" };
  if (id === round.question.id) return { round: { ...round, status: "correct" }, outcome: "correct" };
  if (round.picks.includes(id)) return { round, outcome: "repeat" };
  const picks = [...round.picks, id];
  if (picks.length >= TRIES) return { round: { ...round, picks, status: "revealed" }, outcome: "out" };
  return { round: { ...round, picks }, outcome: "wrong" };
}

export const giveUp = (round) => (round.status === "asking" ? { ...round, status: "revealed" } : round);

/** How a finished round went: 1, 2 or 3 for the try that landed, 0 for a miss. */
export const markOf = (round) => (round.status === "correct" ? round.picks.length + 1 : 0);

export const pointsFor = (mark) => (mark ? POINTS[mark - 1] : 0);
export const scoreOf = (marks) => marks.reduce((sum, m) => sum + pointsFor(m), 0);
export const MAX_DAILY = DAILY_LENGTH * POINTS[0];

/* ------------------------------------------------------------------- daily -- */

const SQUARES = ["🟥", "🟩", "🟨", "🟧"];
export const squares = (marks) => marks.map((m) => SQUARES[m]).join("");

export function shareText({ key, marks, streak, ms }) {
  const lines = [`Geo #${dayNumber(key)} · ${scoreOf(marks)}/${MAX_DAILY}`, squares(marks)];
  const extras = [];
  if (streak > 1) extras.push(`🔥 ${streak}`);
  if (ms) extras.push(clock(ms));
  if (extras.length) lines.push(extras.join(" · "));
  return lines.join("\n");
}

/**
 * Streaks and averages from the saved days ({ [dayKey]: { marks, done } }).
 * A streak survives until a whole day is skipped: yesterday's still counts today.
 */
export function dailyStats(days, today) {
  const done = Object.keys(days)
    .filter((k) => days[k]?.done)
    .sort();
  let best = 0;
  let run = 0;
  let prev = null;
  for (const k of done) {
    run = prev && shiftDay(prev, 1) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  const alive = prev === today || prev === shiftDay(today, -1);
  const total = done.reduce((sum, k) => sum + scoreOf(days[k].marks), 0);
  return {
    played: done.length,
    streak: alive ? run : 0,
    best,
    average: done.length ? total / done.length : 0,
  };
}

/* ---------------------------------------------------------------- training -- */

/*
 * Leitner boxes. A first-try answer moves a card up a box; a miss drops it two
 * and brings it back within a few questions. Low boxes are drawn more often,
 * so what she keeps missing keeps coming, and what she knows fades out.
 * A mastery entry is [box, seen, firstTry].
 */
const WEIGHT_UNSEEN = 5;
const WEIGHTS = [8, 5, 3, 1.5, 0.8, 0.4];

export const boxOf = (mastery, key) => mastery[key]?.[0] ?? 0;

export function grade(mastery, key, mark) {
  const [box, seen, first] = mastery[key] || [0, 0, 0];
  const next = mark === 1 ? Math.min(TOP_BOX, box + 1) : mark === 0 ? Math.max(0, box - 2) : box;
  return { ...mastery, [key]: [next, seen + 1, first + (mark === 1 ? 1 : 0)] };
}

export const masteredCount = (mastery, keys) => keys.reduce((n, k) => n + (boxOf(mastery, k) >= MASTERED ? 1 : 0), 0);

export const startSession = () => ({ turn: 0, recent: [], retry: [], asked: 0, first: 0, streak: 0, bestStreak: 0 });

/** Choose the next question. Returns { question, session } with the turn advanced. */
export function nextQuestion(pool, mastery, session, rand = Math.random) {
  const turn = session.turn + 1;
  const byKey = new Map(pool.map((q) => [questionKey(q), q]));
  const last = session.recent[session.recent.length - 1];

  let key = null;
  const due = session.retry.find((r) => r.due <= turn && byKey.has(r.key) && r.key !== last);
  if (due) key = due.key;
  else {
    const hold = new Set(session.recent.slice(-Math.min(6, Math.max(0, pool.length - 1))));
    const waiting = new Set(session.retry.map((r) => r.key));
    let open = pool.filter((q) => !hold.has(questionKey(q)) && !waiting.has(questionKey(q)));
    if (!open.length) open = pool.filter((q) => questionKey(q) !== last);
    if (!open.length) open = pool;
    const weights = open.map((q) => {
      const entry = mastery[questionKey(q)];
      return entry ? WEIGHTS[entry[0]] : WEIGHT_UNSEEN;
    });
    let roll = rand() * weights.reduce((a, b) => a + b, 0);
    let index = 0;
    while (index < open.length - 1 && roll >= weights[index]) roll -= weights[index++];
    key = questionKey(open[index]);
  }
  return {
    question: byKey.get(key),
    session: {
      ...session,
      turn,
      recent: [...session.recent.slice(-11), key],
      retry: session.retry.filter((r) => r.key !== key),
    },
  };
}

/** Fold a finished round into the session: tallies, the streak, and when to ask it again. */
export function recordRound(session, key, mark) {
  const streak = mark === 1 ? session.streak + 1 : 0;
  const retry = session.retry.filter((r) => r.key !== key);
  if (mark !== 1) retry.push({ key, due: session.turn + (mark === 0 ? 3 : 6) });
  return {
    ...session,
    asked: session.asked + 1,
    first: session.first + (mark === 1 ? 1 : 0),
    streak,
    bestStreak: Math.max(session.bestStreak, streak),
    retry,
  };
}
