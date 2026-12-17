// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTRY_BY_ID } from "../data/countries.mjs";
import { between, roundKm } from "./world.mjs";
import { factLine, missLine, promptFor, territoryLine, verdict, winLine } from "./copy.mjs";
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

test("verdicts and win lines cover every score", () => {
  assert.equal(winLine(1), "First try.");
  assert.equal(winLine(3), "Last try. Phew.");
  assert.equal(verdict(30), "Flawless.");
  for (let s = 0; s <= 30; s++) assert.ok(verdict(s).length > 4);
  assert.notEqual(verdict(29), verdict(30));
  assert.notEqual(verdict(5), verdict(15));
});
