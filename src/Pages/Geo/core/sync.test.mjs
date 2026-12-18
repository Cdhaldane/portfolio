// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DAILY_LENGTH, EPOCH, POINTS, scoreOf } from "./game.mjs";
import { blank, revive } from "./store.mjs";
import { adopt, boardOf, claim, mergeMastery, progressKey, unsent } from "./sync.mjs";

// The server's copy of the rules (CommonJS, under api/). The page and the API
// can't share a module, so this suite is what keeps the two in step.
const server = createRequire(import.meta.url)("../../../../api/_lib/geo-normalize.js");

const CHA = "user_charlie";
const VAN = "user_vanessa";
const TEN = [1, 1, 2, 0, 3, 1, 1, 1, 2, 1]; // 23
const PERFECT = Array(10).fill(1); // 30
const ROUGH = [0, 0, 3, 3, 2, 0, 1, 0, 3, 2]; // 10
const done = (marks, ms = 60000) => ({ marks, picks: [], ms, done: true });

test("the server scores a daily exactly the way the page does", () => {
  assert.equal(server.EPOCH, EPOCH);
  assert.equal(server.DAILY_LENGTH, DAILY_LENGTH);
  assert.deepEqual(server.POINTS.slice(1), POINTS);
  assert.equal(server.POINTS[0], 0);
  for (const marks of [TEN, PERFECT, ROUGH, Array(10).fill(0), [3, 2, 1, 0, 3, 2, 1, 0, 3, 2]]) {
    assert.equal(server.scoreOf(marks), scoreOf(marks));
  }
});

test("and merges training progress by the same rule", () => {
  const phone = { "c:004": [2, 5, 3], "c:008": [1, 2, 1], "k:012": [4, 9, 8], "c:020": [3, 3, 3] };
  const laptop = { "c:004": [4, 8, 6], "c:008": [0, 2, 1], "c:016": [1, 1, 1], "c:020": [3, 3, 2] };
  const sorted = (m) => Object.fromEntries(Object.entries(m).sort());
  assert.deepEqual(sorted(mergeMastery(phone, laptop)), sorted(server.mergeMastery(phone, laptop)));
  assert.deepEqual(sorted(mergeMastery(laptop, phone)), sorted(server.mergeMastery(laptop, phone)));
  assert.deepEqual(sorted(mergeMastery(phone, laptop)), sorted(mergeMastery(laptop, phone)));
});

test("merging hands back the same map when there is nothing to learn from the other", () => {
  const mine = { "c:004": [4, 8, 6], "c:008": [1, 2, 1] };
  assert.equal(mergeMastery(mine, { "c:004": [2, 5, 3] }), mine);
  assert.equal(mergeMastery(mine, { "c:008": [1, 2, 1] }), mine);
  assert.equal(mergeMastery(mine, null), mine);
  assert.equal(mergeMastery(mine, {}), mine);
  assert.notEqual(mergeMastery(mine, { "c:012": [1, 1, 1] }), mine);
});

test("progress compares equal whatever order its cards were saved in", () => {
  const a = { "c:004": [1, 2, 1], "k:008": [3, 4, 3] };
  const b = { "k:008": [3, 4, 3], "c:004": [1, 2, 1] };
  assert.equal(progressKey(a, 5), progressKey(b, 5));
  assert.notEqual(progressKey(a, 5), progressKey(a, 6));
  assert.notEqual(progressKey(a, 5), progressKey({ ...a, "c:004": [2, 3, 2] }, 5));
  assert.equal(progressKey({}, 0), progressKey(undefined, undefined));
});

test("what was played before signing in goes to the first account to sign in here", () => {
  const store = { ...blank(), deck: "mixed", daily: { "2026-12-17": done(TEN) }, mastery: { "c:004": [1, 1, 1] } };
  const mine = claim(store, CHA, blank);
  assert.equal(mine.owner, CHA);
  assert.deepEqual(mine.daily, store.daily);
  assert.deepEqual(mine.mastery, store.mastery);
  // Signing in again changes nothing at all.
  assert.equal(claim(mine, CHA, blank), mine);
  assert.equal(claim(store, null, blank), store);
});

test("a different account on the same device starts clean, and keeps only the map settings", () => {
  const charlies = { ...blank(), owner: CHA, view: "flat", deck: "capitals", region: "EU", bestStreak: 9, daily: { "2026-12-17": done(TEN) }, mastery: { "c:004": [1, 1, 1] } };
  const hers = claim(charlies, VAN, blank);
  assert.deepEqual(hers, { ...blank(), owner: VAN, view: "flat", deck: "capitals", region: "EU" });
  // The owner survives a reload.
  assert.equal(revive(JSON.parse(JSON.stringify(hers))).owner, VAN);
  assert.equal(revive({ owner: 42 }).owner, null);
});

test("only finished days the server lacks are sent, oldest first", () => {
  const daily = {
    "2026-12-19": done(PERFECT, 41000),
    "2026-12-17": done(TEN, 65000),
    "2026-12-18": done(ROUGH),
    "2026-12-20": { marks: [1, 2, 0], picks: ["004"], ms: 9000, done: false }, // still being played
    "2026-12-16": { marks: [1, 1], picks: [], ms: 0, done: true }, // marked done but short: never sent
  };
  assert.deepEqual(unsent(daily, [{ day: "2026-12-18", marks: ROUGH }]), [
    { day: "2026-12-17", marks: TEN, ms: 65000 },
    { day: "2026-12-19", marks: PERFECT, ms: 41000 },
  ]);
  assert.deepEqual(unsent(daily, [{ day: "2026-12-17" }, { day: "2026-12-18" }, { day: "2026-12-19" }]), []);
  assert.deepEqual(unsent({}, []), []);
});

test("days finished on another device arrive as done, and the server's result is the one kept", () => {
  const daily = {
    "2026-12-17": done(TEN, 65000),
    "2026-12-18": { marks: [1, 2], picks: ["004"], ms: 9000, done: false }, // half-played here, finished elsewhere
    "2026-12-19": done(PERFECT, 30000), // replayed here after the first result was already in
  };
  const mine = [
    { day: "2026-12-17", marks: TEN, ms: 65000 },
    { day: "2026-12-18", marks: ROUGH, ms: 80000 },
    { day: "2026-12-19", marks: TEN, ms: 50000 },
    { day: "2026-12-20", marks: PERFECT, ms: 20000 },
  ];
  const out = adopt(daily, mine);
  assert.equal(out["2026-12-17"], daily["2026-12-17"]); // untouched
  assert.deepEqual(out["2026-12-18"], done(ROUGH, 80000));
  assert.deepEqual(out["2026-12-19"], done(TEN, 50000));
  assert.deepEqual(out["2026-12-20"], done(PERFECT, 20000));
  assert.notEqual(out["2026-12-20"].marks, mine[3].marks); // a copy, not the server's array
  // Nothing new: the very same object, so nothing re-renders or re-saves.
  assert.equal(adopt(out, mine), out);
  assert.equal(adopt(daily, []), daily);
  // And once adopted there is nothing left to send.
  assert.deepEqual(unsent(out, mine), []);
});

test("the board lines the days up, newest first, with whoever is asking in front", () => {
  const players = [
    { id: CHA, name: "Charlie" },
    { id: VAN, name: "Vanessa" },
  ];
  const days = [
    { day: "2026-12-17", player: CHA, marks: TEN, ms: 1 }, // 23
    { day: "2026-12-17", player: VAN, marks: PERFECT, ms: 1 }, // 30: hers
    { day: "2026-12-18", player: CHA, marks: TEN, ms: 1 }, // 23
    { day: "2026-12-18", player: VAN, marks: TEN, ms: 1 }, // 23: level
    { day: "2026-12-19", player: VAN, marks: ROUGH, ms: 1 }, // only she played
    { day: "2026-12-20", player: CHA, marks: PERFECT, ms: 1 }, // 30: his
    { day: "2026-12-20", player: VAN, marks: ROUGH, ms: 1 }, // 10
  ];
  const board = boardOf({ me: VAN, players, days, today: "2026-12-20" });

  assert.deepEqual(
    board.players.map((p) => [p.name, p.you, p.wins, p.played, p.streak]),
    [
      ["Vanessa", true, 1, 4, 4],
      ["Charlie", false, 1, 3, 1], // he skipped the 19th, so his run is one day old
    ]
  );
  assert.equal(board.players[0].average, (30 + 23 + 10 + 10) / 4);
  assert.equal(board.ties, 1);
  assert.equal(board.level, 3);
  assert.deepEqual(
    board.rows.map((r) => [r.day, r.number, r.entries.map((e) => (e ? e.score : null)), r.winner, r.tied]),
    [
      ["2026-12-20", 4, [10, 30], CHA, false],
      ["2026-12-19", 3, [10, null], null, false], // a day alone is nobody's win
      ["2026-12-18", 2, [23, 23], null, true],
      ["2026-12-17", 1, [30, 23], VAN, false],
    ]
  );
});

test("a day just finished here shows on the board before it has been sent", () => {
  const players = [{ id: CHA, name: "Charlie" }, { id: VAN, name: "Vanessa" }];
  const days = [{ day: "2026-12-20", player: VAN, marks: TEN, ms: 1 }];
  const local = {
    "2026-12-20": done(PERFECT, 42000),
    "2026-12-21": { marks: [1, 2], picks: [], ms: 0, done: false }, // not finished: not on the board
  };
  const board = boardOf({ me: CHA, players, days, local, today: "2026-12-20" });
  assert.equal(board.rows.length, 1);
  assert.deepEqual(board.rows[0].entries, [
    { marks: PERFECT, score: 30, ms: 42000 },
    { marks: TEN, score: 23, ms: 1 },
  ]);
  assert.equal(board.rows[0].winner, CHA);

  // Once the server has it, the server's copy is shown, not the device's.
  const synced = boardOf({ me: CHA, players, days: [...days, { day: "2026-12-20", player: CHA, marks: ROUGH, ms: 7 }], local, today: "2026-12-20" });
  assert.equal(synced.rows[0].entries[0].score, 10);
});

test("a board of one is still a board", () => {
  const board = boardOf({ me: CHA, players: [{ id: CHA, name: "" }], days: [], local: { "2026-12-20": done(TEN) }, today: "2026-12-20" });
  assert.deepEqual(board.players.map((p) => [p.id, p.name, p.wins, p.played]), [[CHA, "", 0, 1]]);
  assert.equal(board.rows[0].winner, null);
  assert.equal(board.level, 0);
  const empty = boardOf({ me: CHA, players: [{ id: CHA, name: "Charlie" }], days: [], today: "2026-12-20" });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.players[0].streak, 0);
});
