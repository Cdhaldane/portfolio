const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./mystery-case");
const { LARKSPUR } = require("./mystery-seed");
const claude = require("./mystery-claude");

const house = () => C.sanitizeCase(LARKSPUR).value;
const clone = (v) => JSON.parse(JSON.stringify(v));

test("the house case is a valid case", () => {
  const r = C.sanitizeCase(LARKSPUR);
  assert.equal(r.ok, true, r.errors && r.errors.join("\n"));
  assert.equal(r.value.suspects.length, 5);
  assert.equal(r.value.solution.killer, "E");
});

test("nights turn over at 4 am Toronto time, not at midnight or in UTC", () => {
  // 2026-12-02 03:30 EST = 08:30 UTC: still the night of Dec 1
  assert.equal(C.nightOf(Date.UTC(2026, 11, 2, 8, 30)), "2026-12-01");
  // 04:30 EST = 09:30 UTC: the night of Dec 2
  assert.equal(C.nightOf(Date.UTC(2026, 11, 2, 9, 30)), "2026-12-02");
  // summer: EDT is UTC-4, so 4 am is 08:00 UTC
  assert.equal(C.nightOf(Date.UTC(2027, 6, 10, 7, 59)), "2027-07-09");
  assert.equal(C.nightOf(Date.UTC(2027, 6, 10, 8, 1)), "2027-07-10");
});

test("night arithmetic and case numbers", () => {
  assert.equal(C.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(C.addDays("2027-03-14", -1), "2027-03-13");
  assert.equal(C.caseNumber("2026-12-01"), 1);
  assert.equal(C.caseNumber("2027-12-01"), 366);
  assert.equal(C.isNight("2026-12-01"), true);
  assert.equal(C.isNight("2026-13-01"), false);
  assert.equal(C.isNight("tonight"), false);
});

test("themes rotate by night and by retry", () => {
  assert.notEqual(C.themeFor("2026-12-01"), C.themeFor("2026-12-02"));
  assert.notEqual(C.themeFor("2026-12-01", 0), C.themeFor("2026-12-01", 1));
  assert.ok(C.THEMES.includes(C.themeFor("2030-05-05", 2)));
});

test("scoring rewards the killer, then the motive, then questions saved", () => {
  assert.equal(C.scoreFor({ solved: false, motiveRight: true, asked: 3 }), 0);
  assert.equal(C.scoreFor({ solved: true, motiveRight: false, asked: 20 }), 500);
  assert.equal(C.scoreFor({ solved: true, motiveRight: true, asked: 12 }), 830);
});

test("the public case carries no truth, secrets, testimony or answer", () => {
  const c = house();
  const pub = C.publicCase(c, "2026-12-01");
  const text = JSON.stringify(pub);
  assert.equal(pub.number, 1);
  assert.equal(pub.questions, C.QUESTIONS);
  assert.deepEqual(pub.file.map((f) => f.id), ["F1", "F2", "F3", "F4"]);
  for (const s of c.suspects) {
    assert.ok(!text.includes(s.truth.slice(0, 40)), `${s.id} truth leaked`);
    assert.ok(!text.includes(s.claim.slice(0, 40)), `${s.id} claim leaked`);
    assert.ok(!text.includes(s.hiding.slice(0, 40)), `${s.id} secret leaked`);
  }
  for (const f of c.facts.filter((x) => x.source !== "file")) assert.ok(!text.includes(f.text), `${f.id} leaked`);
  assert.ok(!text.includes(c.solution.story.slice(0, 40)));
  assert.equal(pub.solution, undefined);
  assert.ok(pub.suspects.every((s) => Object.keys(s).sort().join() === "age,id,look,name,relation,role"));
});

test("the notebook only shows testimony, by id", () => {
  const c = house();
  assert.deepEqual(C.notebookFacts(c, ["F9", "F1", "nope", "F13"]).map((f) => f.id), ["F9", "F13"]);
});

test("the reveal carries the proof with each fact's text", () => {
  const r = C.revealCase(house());
  assert.equal(r.killer, "E");
  assert.ok(r.proof.every((p) => p.text && p.why));
  assert.equal(r.facts.length, 20);
});

test("sanitizeCase rejects unfair or broken drafts and says why", () => {
  const bad = clone(LARKSPUR);
  bad.solution.killer = "C"; // Lucie holds three key facts, but only 2 others remain with the rule below
  bad.facts.forEach((f) => {
    if (f.source !== "C") f.key = false;
  });
  const r = C.sanitizeCase(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /killer talking|at least 3 key/.test(e)), r.errors.join());

  const few = clone(LARKSPUR);
  few.suspects = few.suspects.slice(0, 3);
  assert.ok(C.sanitizeCase(few).errors.some((e) => /4 or 5 suspects/.test(e)));

  const motives = clone(LARKSPUR);
  motives.motives.pop();
  assert.ok(C.sanitizeCase(motives).errors.some((e) => /four motives/.test(e)));

  const ghost = clone(LARKSPUR);
  ghost.solution.proof = [{ fact: "F99", why: "made up" }];
  assert.ok(C.sanitizeCase(ghost).errors.some((e) => /proof/.test(e)));

  assert.equal(C.sanitizeCase(null).ok, false);
});

test("a suspect's sheet holds only their own facts, and only the killer is told never to confess", () => {
  const c = house();
  const lucie = claude.suspectSystem(c, "C");
  assert.match(lucie, /know nothing about the detective/);
  assert.ok(lucie.includes("[F13]"));
  assert.ok(!lucie.includes("[F9]"));
  assert.ok(lucie.includes("You did not kill Desmond Vale"));
  assert.ok(!lucie.includes(c.solution.story.slice(0, 40)));
  const imogen = claude.suspectSystem(c, "E");
  assert.ok(imogen.includes("You killed Desmond Vale"));
  assert.ok(imogen.includes("[F19]"));
});

test("the checker sees accounts and facts but never truths, secrets or the answer", () => {
  const c = house();
  const p = claude.checkPrompt(c);
  assert.ok(p.includes(c.suspects[0].claim));
  assert.ok(p.includes(c.facts[12].text));
  // A truth can open with a line that is also a shareable fact, so look for the whole thing.
  for (const s of c.suspects) {
    assert.ok(!p.includes(s.truth), `${s.id} truth leaked`);
    assert.ok(!p.includes(s.pressure), `${s.id} pressure leaked`);
  }
  assert.ok(!p.includes(c.solution.story.slice(0, 40)));
  assert.ok(!p.includes(c.solution.method.slice(0, 40)));
});

test("judge passes only a certain, correct, testimony-dependent solve", () => {
  const c = house();
  const ok = { killer: "E", motive: 0, proof: ["F9", "F13"], confidence: "certain", fileAlone: false, problems: [{ severity: "minor", note: "x" }] };
  assert.equal(claude.judge(c, ok).pass, true);
  assert.equal(claude.judge(c, { ...ok, killer: "A" }).pass, false);
  assert.equal(claude.judge(c, { ...ok, motive: 2 }).pass, false);
  assert.match(claude.judge(c, { ...ok, confidence: "probable" }).note, /isn't ruled out/);
  assert.equal(claude.judge(c, { ...ok, confidence: "probable" }).pass, false);
  assert.equal(claude.judge(c, { ...ok, confidence: "probable" }, { lenient: true }).pass, true);
  assert.equal(claude.judge(c, { ...ok, confidence: "unclear" }, { lenient: true }).pass, false);
  assert.equal(claude.judge(c, { ...ok, fileAlone: true }).pass, false);
  const blocked = claude.judge(c, { ...ok, problems: [{ severity: "blocking", note: "two coats are both tan" }] });
  assert.equal(blocked.pass, false);
  assert.match(blocked.note, /two coats/);
});

test("askParams replays this suspect's earlier turns before the new question", () => {
  const c = house();
  const p = claude.askParams(c, "B", [{ question: "Where were you?", answer: "Out back." }], "What did you see?");
  assert.deepEqual(
    p.messages.map((m) => m.role),
    ["user", "assistant", "user"]
  );
  assert.equal(p.messages[2].content, "Detective: What did you see?");
  assert.equal(p.output_config.effort, "low");
  assert.ok(p.system[0].cache_control);
});

test("the writer prompt names the setting, the cast and the cases to avoid", () => {
  const p = claude.writeParams({ night: "2026-12-05", theme: "a lighthouse", cast: 4, avoid: ["Last Call at the Larkspur (victim: owner)"] });
  const text = p.messages[0].content;
  assert.match(text, /case #5/);
  assert.match(text, /a lighthouse/);
  assert.match(text, /ids A to D/);
  assert.match(text, /Larkspur/);
  assert.match(text, /positively cleared/);
  assert.match(text, /Nothing may be left empty/);
  // the story is generated before the proof and timeline
  const order = Object.keys(p.output_config.format.schema.properties.solution.properties);
  assert.ok(order.indexOf("story") < order.indexOf("proof") && order.indexOf("story") < order.indexOf("timeline"));
  assert.equal(p.output_config.format.type, "json_schema");
  assert.equal(p.fallbacks, undefined); // batches reject it
});
