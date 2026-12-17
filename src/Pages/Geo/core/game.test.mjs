// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTRIES } from "../data/countries.mjs";
import {
  DAILY_CAPITALS,
  DAILY_LENGTH,
  EPOCH,
  MASTERED,
  MAX_DAILY,
  boxOf,
  clock,
  dailyQuestions,
  dailyStats,
  dayKey,
  dayNumber,
  giveUp,
  grade,
  guess,
  markOf,
  masteredCount,
  msUntilTomorrow,
  nextQuestion,
  questionKey,
  recordRound,
  scoreOf,
  seeded,
  shareText,
  shiftDay,
  squares,
  startRound,
  startSession,
  trainingPool,
} from "./game.mjs";

const IDS = COUNTRIES.map((c) => c.id);

test("days: keys, numbers and the clock", () => {
  assert.equal(dayKey(new Date(2026, 11, 17, 23, 59)), "2026-12-17");
  assert.equal(dayKey(new Date(2027, 0, 3, 0, 1)), "2027-01-03");
  assert.equal(dayNumber(EPOCH), 1);
  assert.equal(dayNumber("2026-12-18"), 2);
  assert.equal(dayNumber("2027-12-17"), 366);
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDay("2027-03-01", -1), "2027-02-28");
  assert.equal(msUntilTomorrow(new Date(2026, 11, 17, 23, 0, 0)), 3600000);
  assert.equal(clock(125000), "2:05");
  assert.equal(clock(3725000), "1:02:05");
  assert.equal(clock(-5), "0:00");
});

test("the daily is ten distinct countries, four by capital, the same for everyone", () => {
  const a = dailyQuestions("2026-12-17", IDS);
  const b = dailyQuestions("2026-12-17", IDS.slice().reverse());
  assert.deepEqual(a, b);
  assert.equal(a.length, DAILY_LENGTH);
  assert.equal(new Set(a.map((q) => q.id)).size, DAILY_LENGTH);
  assert.equal(a.filter((q) => q.kind === "capital").length, DAILY_CAPITALS);
  assert.ok(a.every((q) => IDS.includes(q.id)));
  assert.notDeepEqual(a, dailyQuestions("2026-12-18", IDS));
});

test("a cycle of dailies never repeats a country, and the next cycle is dealt afresh", () => {
  const seen = new Set();
  for (let d = 0; d < 19; d++) for (const q of dailyQuestions(shiftDay(EPOCH, d), IDS)) seen.add(q.id);
  assert.equal(seen.size, 190);
  const next = dailyQuestions(shiftDay(EPOCH, 19), IDS);
  assert.equal(next.length, DAILY_LENGTH);
  assert.notDeepEqual(next, dailyQuestions(EPOCH, IDS));
  // Days before the epoch still deal a full, valid hand.
  assert.equal(new Set(dailyQuestions("2026-01-01", IDS).map((q) => q.id)).size, DAILY_LENGTH);
});

test("a round: three tries, and the try that lands is the mark", () => {
  const q = { kind: "country", id: "404" };
  let step = guess(startRound(q), "404");
  assert.equal(step.outcome, "correct");
  assert.equal(markOf(step.round), 1);

  step = guess(startRound(q), "894");
  assert.equal(step.outcome, "wrong");
  step = guess(step.round, "894");
  assert.equal(step.outcome, "repeat");
  assert.equal(step.round.picks.length, 1);
  step = guess(step.round, "800");
  assert.equal(step.outcome, "wrong");
  step = guess(step.round, "404");
  assert.equal(step.outcome, "correct");
  assert.equal(markOf(step.round), 3);
  assert.equal(guess(step.round, "012").outcome, "closed");

  step = guess(guess(guess(startRound(q), "1").round, "2").round, "3");
  assert.equal(step.outcome, "out");
  assert.equal(step.round.status, "revealed");
  assert.equal(markOf(step.round), 0);
  assert.equal(markOf(giveUp(startRound(q))), 0);
});

test("scoring and the share card", () => {
  const marks = [1, 1, 2, 1, 0, 1, 3, 1, 1, 2];
  assert.equal(scoreOf(marks), 3 * 6 + 2 * 2 + 1);
  assert.equal(MAX_DAILY, 30);
  assert.equal(squares(marks), "🟩🟩🟨🟩🟥🟩🟧🟩🟩🟨");
  assert.equal(shareText({ key: "2026-12-19", marks, streak: 3, ms: 222000 }), "Geo #3 · 23/30\n🟩🟩🟨🟩🟥🟩🟧🟩🟩🟨\n🔥 3 · 3:42");
  assert.equal(shareText({ key: EPOCH, marks, streak: 1, ms: 0 }), "Geo #1 · 23/30\n🟩🟩🟨🟩🟥🟩🟧🟩🟩🟨");
});

test("streaks run through yesterday and break on a skipped day", () => {
  const day = (marks, done = true) => ({ marks, done });
  const days = {
    "2026-12-10": day([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]),
    "2026-12-12": day([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]),
    "2026-12-13": day([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    "2026-12-14": day([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]),
    "2026-12-15": day([1, 1], false),
  };
  assert.deepEqual(dailyStats(days, "2026-12-14"), { played: 4, streak: 3, best: 3, average: (30 + 30 + 0 + 20) / 4 });
  assert.equal(dailyStats(days, "2026-12-15").streak, 3); // today not finished yet
  assert.equal(dailyStats(days, "2026-12-16").streak, 0); // the 15th was skipped
  assert.deepEqual(dailyStats({}, "2026-12-16"), { played: 0, streak: 0, best: 0, average: 0 });
});

test("boxes: first-try answers climb, a miss falls two", () => {
  let m = {};
  for (let i = 0; i < MASTERED; i++) m = grade(m, "c:404", 1);
  assert.equal(boxOf(m, "c:404"), MASTERED);
  assert.equal(masteredCount(m, ["c:404", "c:894"]), 1);
  m = grade(m, "c:404", 2);
  assert.equal(boxOf(m, "c:404"), MASTERED);
  m = grade(m, "c:404", 0);
  assert.equal(boxOf(m, "c:404"), MASTERED - 2);
  assert.deepEqual(m["c:404"], [1, 5, 3]);
  for (let i = 0; i < 9; i++) m = grade(m, "c:404", 1);
  assert.equal(boxOf(m, "c:404"), 5);
  assert.equal(boxOf(grade({}, "k:1", 0), "k:1"), 0);
});

test("training pools follow the deck", () => {
  assert.equal(trainingPool("countries", IDS).length, 197);
  assert.equal(trainingPool("capitals", IDS).every((q) => q.kind === "capital"), true);
  assert.equal(trainingPool("mixed", IDS).length, 394);
});

test("training never asks the same thing twice running, and brings a miss back", () => {
  const pool = trainingPool("countries", IDS.slice(0, 30));
  const rand = seeded(7);
  let session = startSession();
  let mastery = {};
  let last = null;
  let missedKey = null;
  let missedAt = 0;
  let cameBack = 0;
  for (let i = 0; i < 200; i++) {
    const step = nextQuestion(pool, mastery, session, rand);
    const key = questionKey(step.question);
    assert.notEqual(key, last);
    last = key;
    session = step.session;
    if (missedKey && key === missedKey && !cameBack) cameBack = session.turn;
    const mark = i === 4 ? 0 : 1;
    if (i === 4) {
      missedKey = key;
      missedAt = session.turn;
    }
    mastery = grade(mastery, key, mark);
    session = recordRound(session, key, mark);
  }
  assert.equal(cameBack, missedAt + 3);
  assert.equal(session.asked, 200);
  assert.equal(session.first, 199);
  assert.equal(session.bestStreak, 195);
});

test("training leans on what she gets wrong", () => {
  const pool = trainingPool("countries", IDS.slice(0, 40));
  const weak = questionKey(pool[0]);
  const strong = questionKey(pool[1]);
  let mastery = { [weak]: [0, 4, 0], [strong]: [5, 9, 9] };
  for (const q of pool.slice(2)) mastery[questionKey(q)] = [2, 3, 2];
  const rand = seeded(11);
  let session = startSession();
  const count = { [weak]: 0, [strong]: 0 };
  for (let i = 0; i < 3000; i++) {
    const step = nextQuestion(pool, mastery, session, rand);
    session = step.session;
    const key = questionKey(step.question);
    if (key in count) count[key]++;
  }
  assert.ok(count[weak] > count[strong] * 6, `weak ${count[weak]} vs strong ${count[strong]}`);
});

test("a one-question pool still works", () => {
  const pool = trainingPool("countries", ["404"]);
  let session = startSession();
  for (let i = 0; i < 4; i++) {
    const step = nextQuestion(pool, {}, session, seeded(1));
    assert.equal(step.question.id, "404");
    session = recordRound(step.session, "c:404", 0);
  }
});
