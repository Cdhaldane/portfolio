/*
 * Geo with an account: how what's on this device and what's on the server
 * become one, and how the days line up into a scoreboard. Pure functions over
 * plain data (core/sync.test.mjs); the fetching lives in account/.
 *
 * The device stays the place a game is played. Signing in only means its
 * finished days are also kept on the server, where the other player's are.
 */

import { DAILY_LENGTH, dailyStats, dayNumber, scoreOf } from "./game.mjs";

const finished = (day) => Boolean(day?.done) && day.marks.length === DAILY_LENGTH;
const sameMarks = (a, b) => a.length === b.length && a.every((m, i) => m === b[i]);

/**
 * Whose progress this device is holding. Whatever was played before anyone
 * signed in goes to the first account to sign in here; a different account
 * signing in later starts clean, so one person's days are never sent up as
 * another's. The map settings stay either way.
 */
export function claim(store, userId, blank) {
  if (!userId || store.owner === userId) return store;
  if (!store.owner) return { ...store, owner: userId };
  return { ...blank(), view: store.view, deck: store.deck, region: store.region, owner: userId };
}

/** Finished days on this device that the server hasn't got: [{ day, marks, ms }], oldest first. */
export function unsent(daily, mine) {
  const have = new Set(mine.map((d) => d.day));
  return Object.keys(daily)
    .sort()
    .filter((key) => finished(daily[key]) && !have.has(key))
    .map((key) => ({ day: key, marks: daily[key].marks, ms: daily[key].ms || 0 }));
}

/**
 * Fold the account's saved days into this device's. The server's copy is the
 * one that counts (the first result sent for a day stands), so a day finished
 * on another device shows here as done, and can't be played again here.
 * Returns the same object when nothing changed.
 */
export function adopt(daily, mine) {
  let out = daily;
  for (const d of mine) {
    const was = daily[d.day];
    if (finished(was) && sameMarks(was.marks, d.marks)) continue;
    if (out === daily) out = { ...daily };
    out[d.day] = { marks: d.marks.slice(), picks: [], ms: d.ms || 0, done: true };
  }
  return out;
}

/** Of two entries for the same card, the one that has seen more play. */
const newer = (have, other) =>
  other[1] !== have[1] ? other[1] > have[1] : other[0] !== have[0] ? other[0] > have[0] : other[2] > have[2];

/**
 * Two devices' training maps as one: card by card, whichever has been asked
 * more often. The same rule the server applies (api/_lib/geo-normalize.js),
 * so merging here and merging there agree. Returns `mine` itself when it
 * already has everything.
 */
export function mergeMastery(mine, theirs) {
  let out = mine;
  for (const [key, entry] of Object.entries(theirs || {})) {
    const have = mine[key];
    if (have && !newer(have, entry)) continue;
    if (out === mine) out = { ...mine };
    out[key] = entry;
  }
  return out;
}

/** A training map as a string that is the same whatever order its keys came in. */
export const progressKey = (mastery, bestStreak) =>
  JSON.stringify([
    Object.keys(mastery || {})
      .sort()
      .map((key) => [key, ...mastery[key]]),
    bestStreak || 0,
  ]);

/**
 * The scoreboard. `days` are the server's rows ({ day, player, marks, ms });
 * `local` is this device's own days, laid over them so a result shows the
 * moment it is finished, before it has been sent.
 *
 * Returns { players, rows, ties, level }:
 *   players  [{ id, name, you, wins, played, streak, best, average }], me first
 *   rows     newest first: { day, number, entries, winner, tied }, where
 *            entries line up with players ({ marks, score, ms } or null) and
 *            winner is a player id when at least two played and one led
 *   ties     days at least two played and the top score was shared
 *   level    days at least two played (so wins and ties are out of this)
 */
export function boardOf({ me, players, days, local = {}, today }) {
  const order = [me, ...players.map((p) => p.id).filter((id) => id !== me)];
  const names = new Map(players.map((p) => [p.id, p.name]));

  const byDay = new Map();
  const put = (day, player, marks, ms) => {
    if (!byDay.has(day)) byDay.set(day, new Map());
    byDay.get(day).set(player, { marks, score: scoreOf(marks), ms: ms || 0 });
  };
  for (const d of days) put(d.day, d.player, d.marks, d.ms);
  for (const [day, rec] of Object.entries(local)) {
    if (finished(rec) && !byDay.get(day)?.has(me)) put(day, me, rec.marks, rec.ms);
  }

  const rows = [...byDay.keys()]
    .sort()
    .reverse()
    .map((day) => {
      const entries = order.map((id) => byDay.get(day).get(id) || null);
      const played = entries.filter(Boolean);
      const top = played.length > 1 ? Math.max(...played.map((e) => e.score)) : null;
      const leaders = top === null ? [] : order.filter((_, i) => entries[i]?.score === top);
      return { day, number: dayNumber(day), entries, winner: leaders.length === 1 ? leaders[0] : null, tied: leaders.length > 1 };
    });

  return {
    players: order.map((id, i) => {
      const own = {};
      for (const row of rows) if (row.entries[i]) own[row.day] = { marks: row.entries[i].marks, done: true };
      return { id, name: names.get(id) || "", you: id === me, wins: rows.filter((r) => r.winner === id).length, ...dailyStats(own, today) };
    }),
    rows,
    ties: rows.filter((r) => r.tied).length,
    level: rows.filter((r) => r.entries.filter(Boolean).length > 1).length,
  };
}
