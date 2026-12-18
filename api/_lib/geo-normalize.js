// Validation for /api/game/geo. Pure functions, no I/O, so the rules are
// unit-tested without Clerk or Neon (geo-normalize.test.js). NOT an endpoint.
//
// The numbers here mirror src/Pages/Geo/core/game.mjs (the page's own rules):
// a daily is ten marks, a mark is the try that landed (1, 2, 3) or 0 for a
// miss, and points run 3, 2, 1. src/Pages/Geo/core/sync.test.mjs loads this
// file next to game.mjs and fails if the two ever disagree.

/** The day of Daily #1. Nothing earlier was ever dealt. */
const EPOCH = "2026-12-17";
const DAILY_LENGTH = 10;
/** Points by mark: a miss, then first, second and third try. */
const POINTS = [0, 3, 2, 1];
/** How far back the scoreboard reaches, and the most days one save may carry. */
const KEEP_DAYS = 400;
const MAX_MS = 6 * 60 * 60 * 1000;
const MAX_NAME = 24;
/** 197 countries, asked two ways. Anything far past that is junk. */
const MAX_KEYS = 600;
const TOP_BOX = 5;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** "c:004" (find the country) or "k:XK" (find it by its capital). */
const KEY_RE = /^[ck]:[0-9A-Z]{2,3}$/;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A real calendar day, written "YYYY-MM-DD". */
function isDay(value) {
  if (typeof value !== "string" || !DAY_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const todayUtc = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

function shiftDay(day, days) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

const scoreOf = (marks) => marks.reduce((sum, m) => sum + POINTS[m], 0);

const isMarks = (marks) =>
  Array.isArray(marks) && marks.length === DAILY_LENGTH && marks.every((m) => m === 0 || m === 1 || m === 2 || m === 3);

/**
 * The finished dailies in a save. A day is the player's own calendar day, so
 * the newest one allowed is tomorrow by the server's clock (somewhere it
 * already is). Entries that don't hold up are dropped, not fatal: one odd day
 * on a phone must not stop the rest from being kept.
 * @returns {{ ok: true, value: Array<{ day, marks, score, ms }> } | { ok: false, error }}
 */
function validateDays(input, now = Date.now()) {
  if (!Array.isArray(input)) return { ok: false, error: "Send the days as a list." };
  if (input.length > KEEP_DAYS) return { ok: false, error: "That's too many days in one go." };
  const newest = shiftDay(todayUtc(now), 1);
  const seen = new Set();
  const value = [];
  for (const raw of input) {
    if (!isObject(raw) || !isDay(raw.day) || raw.day < EPOCH || raw.day > newest) continue;
    if (!isMarks(raw.marks) || seen.has(raw.day)) continue;
    seen.add(raw.day);
    const ms = Number.isFinite(raw.ms) ? Math.min(MAX_MS, Math.max(0, Math.round(raw.ms))) : 0;
    value.push({ day: raw.day, marks: raw.marks.join(""), score: scoreOf(raw.marks), ms });
  }
  return { ok: true, value };
}

/** A training map with only well-formed entries left in it: { key: [box, seen, firstTry] }. */
function cleanMastery(input) {
  const out = {};
  if (!isObject(input)) return out;
  let kept = 0;
  for (const [key, entry] of Object.entries(input)) {
    if (!KEY_RE.test(key) || !Array.isArray(entry) || entry.length !== 3) continue;
    const [box, seen, first] = entry;
    if (!Number.isInteger(box) || box < 0 || box > TOP_BOX) continue;
    if (!Number.isInteger(seen) || seen < 1 || seen > 1e6) continue;
    if (!Number.isInteger(first) || first < 0) continue;
    if (++kept > MAX_KEYS) break;
    out[key] = [box, seen, Math.min(first, seen)];
  }
  return out;
}

/** Of two entries for the same card, the one that has seen more play. */
const newer = (have, other) =>
  other[1] !== have[1] ? other[1] > have[1] : other[0] !== have[0] ? other[0] > have[0] : other[2] > have[2];

/**
 * Two devices' training maps as one: card by card, whichever has been asked
 * more often wins. Saving from a stale phone can therefore never undo what a
 * laptop learned in the meantime. Same rule as the page's (core/sync.mjs).
 */
function mergeMastery(mine, theirs) {
  const out = { ...mine };
  for (const [key, entry] of Object.entries(theirs || {})) {
    if (!out[key] || newer(out[key], entry)) out[key] = entry;
  }
  return out;
}

/** @returns {{ ok: true, value: { mastery, bestStreak } } | { ok: false, error }} */
function validateProgress(body) {
  if (!isObject(body) || !isObject(body.mastery)) return { ok: false, error: "Send the training progress as an object." };
  if (Object.keys(body.mastery).length > MAX_KEYS * 2) return { ok: false, error: "That's too much progress in one go." };
  const streak = Number.isFinite(body.bestStreak) ? Math.min(1e6, Math.max(0, Math.round(body.bestStreak))) : 0;
  return { ok: true, value: { mastery: cleanMastery(body.mastery), bestStreak: streak } };
}

/** What a stored progress blob is trusted to be. */
function readProgress(raw) {
  if (!isObject(raw)) return { mastery: {}, bestStreak: 0 };
  return {
    mastery: cleanMastery(raw.mastery),
    bestStreak: Number.isFinite(raw.bestStreak) ? Math.max(0, Math.round(raw.bestStreak)) : 0,
  };
}

/** A display name: one line, no control characters, short enough for the board. */
function cleanName(value) {
  if (typeof value !== "string") return "";
  return Array.from(value, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
}

module.exports = {
  EPOCH,
  DAILY_LENGTH,
  POINTS,
  KEEP_DAYS,
  isDay,
  todayUtc,
  shiftDay,
  scoreOf,
  validateDays,
  cleanMastery,
  mergeMastery,
  validateProgress,
  readProgress,
  cleanName,
};
