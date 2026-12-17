// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { STORE_KEY, blank, load, pruned, revive, save } from "./store.mjs";

const fakeStorage = () => {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
};

test("a state survives the round trip", () => {
  const storage = fakeStorage();
  const state = { ...blank(), view: "flat", deck: "mixed", region: "AF", bestStreak: 12 };
  state.daily["2026-12-17"] = { marks: [1, 2, 0], picks: ["404"], ms: 61000, done: false };
  state.mastery["c:404"] = [3, 4, 3];
  assert.equal(save(state, storage), true);
  assert.ok(storage.data.has(STORE_KEY));
  assert.deepEqual(load(storage), state);
});

test("junk becomes a clean slate, field by field", () => {
  assert.deepEqual(revive(null), blank());
  assert.deepEqual(revive("nope"), blank());
  assert.deepEqual(revive([1, 2]), blank());
  const state = revive({
    view: "sideways",
    deck: 7,
    daily: { "not-a-day": { marks: [1] }, "2026-12-17": { marks: [1, 9, "x", 3], picks: "no", ms: "soon", done: 1 } },
    mastery: { "c:1": [1, 2], "c:2": [1, 2, 3], "c:3": "x" },
  });
  assert.equal(state.view, "globe");
  assert.equal(state.deck, "countries");
  assert.deepEqual(state.daily, { "2026-12-17": { marks: [1, 3], picks: [], ms: 0, done: true } });
  assert.deepEqual(state.mastery, { "c:2": [1, 2, 3] });

  const storage = fakeStorage();
  storage.setItem(STORE_KEY, "{broken");
  assert.deepEqual(load(storage), blank());
});

test("storage that throws or is missing is survived", () => {
  const hostile = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("full");
    },
  };
  assert.deepEqual(load(hostile), blank());
  assert.equal(save(blank(), hostile), false);
  assert.deepEqual(load(null), blank());
});

test("old days are pruned, today is kept", () => {
  const state = blank();
  for (let i = 0; i < 450; i++) {
    const d = new Date(Date.UTC(2025, 0, 1 + i));
    state.daily[d.toISOString().slice(0, 10)] = { marks: [1], picks: [], ms: 0, done: true };
  }
  const out = pruned(state, "2025-01-01");
  assert.equal(Object.keys(out.daily).length, 401);
  assert.ok(out.daily["2025-01-01"]);
  assert.equal(pruned(blank(), "2025-01-01").daily !== undefined, true);
});
