const test = require("node:test");
const assert = require("node:assert/strict");
const {
  EPOCH,
  isDay,
  shiftDay,
  scoreOf,
  validateDays,
  cleanMastery,
  mergeMastery,
  validateProgress,
  readProgress,
  cleanName,
} = require("./geo-normalize");

const NOW = Date.parse("2026-12-20T15:00:00Z");
const TEN = [1, 1, 2, 0, 3, 1, 1, 1, 2, 1];

test("a day is a real calendar day, written YYYY-MM-DD", () => {
  assert.equal(isDay("2026-12-17"), true);
  assert.equal(isDay("2028-02-29"), true);
  assert.equal(isDay("2027-02-29"), false);
  assert.equal(isDay("2026-13-01"), false);
  assert.equal(isDay("2026-12-7"), false);
  assert.equal(isDay(20261217), false);
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDay("2027-03-01", -1), "2027-02-28");
});

test("a daily scores 3, 2, 1 by the try that landed, and nothing for a miss", () => {
  assert.equal(scoreOf(TEN), 3 + 3 + 2 + 0 + 1 + 3 + 3 + 3 + 2 + 3);
  assert.equal(scoreOf(Array(10).fill(1)), 30);
  assert.equal(scoreOf(Array(10).fill(0)), 0);
});

test("finished dailies are kept with their score worked out here, not taken on trust", () => {
  const parsed = validateDays([{ day: "2026-12-19", marks: TEN, ms: 61234.6, score: 999 }], NOW);
  assert.deepEqual(parsed, { ok: true, value: [{ day: "2026-12-19", marks: "1120311121", score: 23, ms: 61235 }] });
});

test("days Geo never dealt are dropped, and the good ones still go through", () => {
  const parsed = validateDays(
    [
      { day: "2026-12-16", marks: TEN }, // before Daily #1
      { day: EPOCH, marks: TEN },
      { day: "2026-12-21", marks: TEN }, // tomorrow here is already today somewhere
      { day: "2026-12-22", marks: TEN }, // nobody is that far ahead
      { day: "2026-12-18", marks: TEN.slice(0, 9) }, // not finished
      { day: "2026-12-18", marks: [...TEN.slice(0, 9), 4] }, // not a mark
      { day: "2026-12-19", marks: TEN, ms: -5 },
      { day: "2026-12-19", marks: Array(10).fill(1) }, // the same day twice: the first is kept
      null,
      "2026-12-20",
    ],
    NOW
  );
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.value.map((d) => d.day),
    [EPOCH, "2026-12-21", "2026-12-19"]
  );
  assert.equal(parsed.value[2].ms, 0);
  assert.equal(parsed.value[2].marks, "1120311121");
});

test("a save that isn't a list, or is absurdly long, is refused outright", () => {
  assert.equal(validateDays({ day: EPOCH }, NOW).ok, false);
  assert.equal(validateDays(undefined, NOW).ok, false);
  assert.equal(validateDays(Array(401).fill({ day: EPOCH, marks: TEN }), NOW).ok, false);
  assert.deepEqual(validateDays([], NOW), { ok: true, value: [] });
});

test("training progress keeps only well-formed cards", () => {
  assert.deepEqual(
    cleanMastery({
      "c:004": [3, 7, 5],
      "k:XK": [0, 1, 0],
      "c:250": [2, 4, 9], // more first tries than plays: capped
      "x:004": [1, 1, 1],
      "c:4": [1, 1, 1],
      "c:008": [6, 1, 1], // no such box
      "c:012": [1, 0, 0], // never asked
      "c:016": [1, 2],
      "c:020": "3,1,1",
    }),
    { "c:004": [3, 7, 5], "k:XK": [0, 1, 0], "c:250": [2, 4, 4] }
  );
  assert.deepEqual(cleanMastery(null), {});
  assert.deepEqual(cleanMastery([]), {});
});

test("merging two devices keeps, card by card, the one that has seen more play", () => {
  const phone = { "c:004": [2, 5, 3], "c:008": [1, 2, 1], "k:012": [4, 9, 8] };
  const laptop = { "c:004": [4, 8, 6], "c:008": [0, 2, 1], "c:016": [1, 1, 1] };
  assert.deepEqual(mergeMastery(phone, laptop), {
    "c:004": [4, 8, 6], // asked more often on the laptop
    "c:008": [1, 2, 1], // level on plays: the higher box
    "k:012": [4, 9, 8],
    "c:016": [1, 1, 1],
  });
  // Order doesn't matter, and nothing is ever lost.
  assert.deepEqual(mergeMastery(laptop, phone), mergeMastery(phone, laptop));
  assert.deepEqual(mergeMastery(phone, null), phone);
});

test("a progress save must be an object with a mastery map", () => {
  assert.equal(validateProgress(null).ok, false);
  assert.equal(validateProgress({ mastery: [] }).ok, false);
  assert.deepEqual(validateProgress({ mastery: { "c:004": [1, 1, 1], junk: 1 }, bestStreak: 12.4 }), {
    ok: true,
    value: { mastery: { "c:004": [1, 1, 1] }, bestStreak: 12 },
  });
  assert.equal(validateProgress({ mastery: {}, bestStreak: "lots" }).value.bestStreak, 0);
});

test("whatever is on file reads back as a clean progress object", () => {
  assert.deepEqual(readProgress(null), { mastery: {}, bestStreak: 0 });
  assert.deepEqual(readProgress({ mastery: { "c:004": [1, 1, 1], bad: [9] }, bestStreak: 4 }), {
    mastery: { "c:004": [1, 1, 1] },
    bestStreak: 4,
  });
});

test("names are one short line", () => {
  assert.equal(cleanName("  Vanessa \n"), "Vanessa");
  assert.equal(cleanName("Char\u0000lie\tH"), "Char lie H");
  assert.equal(cleanName("x".repeat(60)).length, 24);
  assert.equal(cleanName(42), "");
  assert.equal(cleanName("   "), "");
});
