/*
 * What Geo remembers between visits, in localStorage on this device: the daily
 * results, the training boxes and the last settings. One JSON blob under one
 * key. This is where a game is played and kept whether or not anyone is signed
 * in; with an account, finished days and training progress are also sent to
 * the server (core/sync.mjs), and `owner` records whose they are.
 *
 * Reads never throw: a missing, corrupt or older blob falls back to a clean
 * slate field by field, and a blocked localStorage (private mode) just means
 * nothing is kept.
 */

export const STORE_KEY = "geo.v1";

const KEEP_DAYS = 400;
const VIEWS = ["globe", "flat"];
const DECKS = ["countries", "capitals", "mixed"];

export const blank = () => ({
  v: 1,
  view: "globe",
  deck: "countries",
  region: "WORLD",
  /** { [dayKey]: { marks: number[], picks: string[], ms: number, done: boolean } } */
  daily: {},
  /** { [questionKey]: [box, seen, firstTry] } */
  mastery: {},
  bestStreak: 0,
  /** The account this device's progress belongs to, once someone has signed in here. */
  owner: null,
});

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Coerce anything into a valid state. */
export function revive(raw) {
  const state = blank();
  if (!isObject(raw)) return state;
  if (VIEWS.includes(raw.view)) state.view = raw.view;
  if (DECKS.includes(raw.deck)) state.deck = raw.deck;
  if (typeof raw.region === "string") state.region = raw.region;
  if (Number.isFinite(raw.bestStreak)) state.bestStreak = raw.bestStreak;
  if (typeof raw.owner === "string" && raw.owner) state.owner = raw.owner;
  if (isObject(raw.daily)) {
    for (const [key, day] of Object.entries(raw.daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !isObject(day) || !Array.isArray(day.marks)) continue;
      state.daily[key] = {
        marks: day.marks.filter((m) => [0, 1, 2, 3].includes(m)),
        picks: Array.isArray(day.picks) ? day.picks.filter((p) => typeof p === "string") : [],
        ms: Number.isFinite(day.ms) ? day.ms : 0,
        done: Boolean(day.done),
      };
    }
  }
  if (isObject(raw.mastery)) {
    for (const [key, entry] of Object.entries(raw.mastery)) {
      if (Array.isArray(entry) && entry.length === 3 && entry.every(Number.isFinite)) state.mastery[key] = entry;
    }
  }
  return state;
}

/** Drop daily records older than KEEP_DAYS, so the blob cannot grow forever. */
export function pruned(state, today) {
  const keys = Object.keys(state.daily).sort();
  if (keys.length <= KEEP_DAYS) return state;
  const keep = new Set(keys.slice(-KEEP_DAYS));
  if (today) keep.add(today);
  return { ...state, daily: Object.fromEntries(Object.entries(state.daily).filter(([k]) => keep.has(k))) };
}

const defaultStorage = () => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

export function load(storage = defaultStorage()) {
  try {
    return revive(JSON.parse(storage?.getItem(STORE_KEY) || "null"));
  } catch {
    return blank();
  }
}

export function save(state, storage = defaultStorage()) {
  try {
    storage?.setItem(STORE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
