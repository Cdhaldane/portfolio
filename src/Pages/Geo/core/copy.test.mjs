// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTRY_BY_ID } from "../data/countries.mjs";
import { between, roundKm } from "./world.mjs";
import { duelLine, factLine, missLine, playerName, promptFor, standingLine, sureLine, territoryLine, verdict, winLine } from "./copy.mjs";
import { boardOf } from "./sync.mjs";
import { named, world } from "./atlas.test-util.mjs";

const kenya = COUNTRY_BY_ID.get("404");

test("the prompt asks by name or by capital", () => {
  assert.deepEqual(promptFor({ kind: "country", id: "404" }, kenya), { kicker: "Find the country", title: "Kenya" });
  assert.equal(promptFor({ kind: "capital", id: "404" }, kenya).title, "Nairobi");
  assert.equal(factLine({ kind: "capital", id: "404" }, kenya), "Nairobi is the capital of Kenya.");
  assert.equal(factLine({ kind: "country", id: "404" }, kenya), "Kenya. Its capital is Nairobi.");
});

test("a miss says how far, then which way", () => {
  const hint = between(world, named("Zambia").key, "404");
  assert.deepEqual(missLine({ name: "Zambia", hint, misses: 1, roundKm }), { lead: "That's Zambia.", detail: "About 850 km off.", turn: "" });
  assert.equal(missLine({ name: "Zambia", hint, misses: 2, roundKm }).turn, "Head north-east.");
  const next = between(world, named("Uganda").key, "404");
  assert.equal(missLine({ name: "Uganda", hint: next, misses: 1, roundKm }).detail, "So close: it shares a border.");
  const far = between(world, named("Chile").key, "404");
  assert.match(missLine({ name: "Chile", hint: far, misses: 1, roundKm }).detail, /^About \d{1,2},\d00 km off\.$/);
});

test("land that is not on the list explains itself", () => {
  assert.equal(territoryLine(named("Greenland")), "Greenland belongs to Denmark, so it isn't on the list.");
  assert.equal(territoryLine(named("Western Sahara")), "Western Sahara: a disputed territory. Not on the list.");
  assert.equal(territoryLine(named("Antarctica")), "Antarctica: no country owns it. Not on the list.");
});

test("giving up says what it costs", () => {
  assert.equal(sureLine({ daily: true, streak: 4 }).fact, "It scores no points.");
  assert.equal(sureLine({ daily: false, streak: 4 }).fact, "It ends your run of 4.");
  assert.equal(sureLine({ daily: false, streak: 0 }).fact, "It comes back in a few questions.");
});

test("verdicts and win lines cover every score", () => {
  assert.equal(winLine(1), "First try.");
  assert.equal(winLine(3), "Last try. Phew.");
  assert.equal(verdict(30), "Flawless.");
  for (let s = 0; s <= 30; s++) assert.ok(verdict(s).length > 4);
  assert.notEqual(verdict(29), verdict(30));
  assert.notEqual(verdict(5), verdict(15));
});

/* --- head to head --- */

const CHA = "user_charlie";
const VAN = "user_vanessa";
const TEN = [1, 1, 2, 0, 3, 1, 1, 1, 2, 1]; // 23
const PERFECT = Array(10).fill(1); // 30
const players = [
  { id: CHA, name: "Charlie" },
  { id: VAN, name: "Vanessa" },
];
const row = (day, player, marks) => ({ day, player, marks, ms: 0 });
const boardFor = (me, days) => boardOf({ me, players, days, today: "2026-12-20" });

test("the board calls you You, and the other player by name", () => {
  const board = boardFor(VAN, []);
  assert.deepEqual(board.players.map(playerName), ["You", "Charlie"]);
  assert.equal(playerName({ you: false, name: "" }), "Player");
});

test("the standing reads from whoever is looking", () => {
  const days = [
    row("2026-12-17", CHA, PERFECT), row("2026-12-17", VAN, TEN), // Charlie
    row("2026-12-18", CHA, PERFECT), row("2026-12-18", VAN, TEN), // Charlie
    row("2026-12-19", CHA, TEN), row("2026-12-19", VAN, PERFECT), // Vanessa
  ];
  assert.equal(standingLine(boardFor(CHA, days)), "You lead 2–1");
  assert.equal(standingLine(boardFor(VAN, days)), "Charlie leads 2–1");
  const level = [...days, row("2026-12-20", CHA, TEN), row("2026-12-20", VAN, PERFECT)];
  assert.equal(standingLine(boardFor(CHA, level)), "Level at 2–2");
  // Nothing to say until a day has been played by both, or with nobody to play against.
  assert.equal(standingLine(boardFor(CHA, [row("2026-12-17", CHA, PERFECT)])), "");
  assert.equal(standingLine(boardOf({ me: CHA, players: [players[0]], days: [], today: "2026-12-20" })), "");
});

test("a finished day is summed up in a line", () => {
  const day = "2026-12-20";
  assert.equal(duelLine(boardFor(CHA, [row(day, CHA, PERFECT), row(day, VAN, TEN)]), day), "You took it by 7.");
  assert.equal(duelLine(boardFor(VAN, [row(day, CHA, PERFECT), row(day, VAN, TEN)]), day), "Charlie took it by 7.");
  assert.equal(duelLine(boardFor(CHA, [row(day, CHA, TEN), row(day, VAN, TEN)]), day), "Level on 23.");
  assert.equal(duelLine(boardFor(CHA, [row(day, CHA, TEN)]), day), "Vanessa hasn't played this one yet.");
  // Before you have played it there is nothing to give away.
  assert.equal(duelLine(boardFor(CHA, [row(day, VAN, TEN)]), day), "");
  assert.equal(duelLine(boardFor(CHA, []), day), "");
});
