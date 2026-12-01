const test = require("node:test");
const assert = require("node:assert/strict");
const { createPipeline, MAX_ATTEMPTS } = require("./mystery-pipeline");
const { LARKSPUR } = require("./mystery-seed");
const { fakeStore, fakeClaude } = require("./__fixtures__/mystery-fakes");

// 6 pm in Toronto on Dec 5 → tonight is 2026-12-05
const NOW = Date.UTC(2026, 11, 5, 23, 0);
const clone = (v) => JSON.parse(JSON.stringify(v));

const setup = (opts = {}) => {
  const store = fakeStore();
  const claude = fakeClaude(opts);
  let t = NOW;
  const pipeline = createPipeline({ store, claude, now: () => t });
  return { store, claude, pipeline, tick: (ms) => (t += ms) };
};

test("a first pass starts drafts for the next three nights, not tonight", async () => {
  const { store, claude, pipeline } = setup();
  const r = await pipeline.advance();
  assert.equal(r.tonight, "2026-12-05");
  assert.deepEqual(claude.calls.submit.map((s) => s.night), ["2026-12-06", "2026-12-07", "2026-12-08"]);
  for (const night of ["2026-12-06", "2026-12-07", "2026-12-08"]) {
    const row = store.cases.get(night);
    assert.equal(row.status, "writing");
    assert.match(row.batch_id, /^batch-/);
  }
  const s = claude.calls.submit[0];
  assert.ok([4, 5].includes(s.cast));
  assert.ok(s.theme);
  assert.deepEqual(s.avoid, ["An Old Case (victim: baker; method: poison)"]);
});

test("the local script can include tonight", async () => {
  const { claude, pipeline } = setup();
  await pipeline.advance({ includeTonight: true });
  assert.equal(claude.calls.submit[0].night, "2026-12-05");
  assert.equal(claude.calls.submit.length, 4);
});

test("a finished draft that passes the check goes live; running and failed batches wait or retry", async () => {
  const { store, claude, pipeline } = setup();
  await pipeline.advance();
  const [b6, b7, b8] = ["2026-12-06", "2026-12-07", "2026-12-08"].map((n) => store.cases.get(n).batch_id);
  claude.results.set(b6, { done: true, raw: clone(LARKSPUR) });
  claude.results.set(b8, { done: true, error: "overloaded" });

  const r = await pipeline.advance();
  assert.equal(store.cases.get("2026-12-06").status, "ready");
  assert.equal(store.cases.get("2026-12-06").data.title, LARKSPUR.title);
  assert.match(store.cases.get("2026-12-06").note, /^certain, solved with/);
  assert.equal(store.cases.get("2026-12-07").status, "writing");
  assert.equal(store.cases.get("2026-12-07").batch_id, b7);
  // the errored night is back in the works on the same pass, on its second try
  const night8 = store.cases.get("2026-12-08");
  assert.equal(night8.status, "writing");
  assert.equal(night8.attempts, 2);
  assert.notEqual(night8.batch_id, b8);
  assert.ok(r.steps.some((s) => s.night === "2026-12-07" && s.wait));
  assert.deepEqual(claude.calls.check, [LARKSPUR.title]);
});

test("a draft that breaks the rules is thrown back without a check", async () => {
  const { store, claude, pipeline } = setup();
  await pipeline.advance();
  const broken = clone(LARKSPUR);
  broken.motives = ["only one"];
  claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: broken });
  const r = await pipeline.advance();
  assert.equal(claude.calls.check.length, 0);
  assert.ok(r.steps.some((s) => s.night === "2026-12-06" && /draft:.*four motives/.test(s.error)));
  assert.equal(store.cases.get("2026-12-06").attempts, 2);
});

test("a case the checker can't solve is redrafted, and a night gives up after three tries", async () => {
  const { store, claude, pipeline } = setup({ verdict: (c) => ({ killer: "A", motive: 2, proof: [], confidence: "unclear", fileAlone: false, problems: [] }) });
  await pipeline.advance();
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: clone(LARKSPUR) });
    await pipeline.advance();
  }
  const row = store.cases.get("2026-12-06");
  assert.equal(row.status, "failed");
  assert.match(row.error, /checker accused A/);
  const before = claude.calls.submit.filter((s) => s.night === "2026-12-06").length;
  await pipeline.advance();
  assert.equal(claude.calls.submit.filter((s) => s.night === "2026-12-06").length, before);
});

test("only the night's last draft may go live on a 'probable' verdict", async () => {
  const { store, claude, pipeline } = setup({
    verdict: (c) => ({ killer: c.solution.killer, motive: c.solution.motive, proof: ["F9"], confidence: "probable", fileAlone: false, problems: [] }),
  });
  await pipeline.advance();
  for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
    claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: clone(LARKSPUR) });
    await pipeline.advance();
    assert.equal(store.cases.get("2026-12-06").status, "writing", `try ${i} is redrafted`);
    assert.match(store.cases.get("2026-12-06").error, /isn't ruled out/);
  }
  claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: clone(LARKSPUR) });
  await pipeline.advance();
  assert.equal(store.cases.get("2026-12-06").status, "ready");
  assert.match(store.cases.get("2026-12-06").note, /^probable/);
});

test("a check that errors leaves the draft written for the next pass", async () => {
  let fail = true;
  const { store, claude, pipeline } = setup({ verdict: () => (fail ? new Error("Claude is busy.") : null) });
  await pipeline.advance();
  claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: clone(LARKSPUR) });
  await pipeline.advance();
  assert.equal(store.cases.get("2026-12-06").status, "written");
  fail = false;
  await pipeline.advance();
  assert.equal(store.cases.get("2026-12-06").status, "ready");
});

test("no check starts without time left for it", async () => {
  const { store, claude, pipeline } = setup();
  await pipeline.advance();
  claude.results.set(store.cases.get("2026-12-06").batch_id, { done: true, raw: clone(LARKSPUR) });
  const r = await pipeline.advance({ budgetMs: 1000 });
  assert.equal(store.cases.get("2026-12-06").status, "written");
  assert.ok(r.steps.some((s) => /no time/.test(s.wait || "")));
});

test("nothing is drafted without an API key", async () => {
  const { claude, pipeline } = setup({ configured: false });
  await pipeline.advance();
  assert.equal(claude.calls.submit.length, 0);
});

test("a live house case is never replaced by a late draft", async () => {
  const { store, claude, pipeline } = setup();
  await pipeline.advance({ includeTonight: true });
  await store.installSeed("2026-12-05", LARKSPUR);
  claude.results.set(`batch-2026-12-05-1`, { done: true, raw: clone(LARKSPUR) });
  await pipeline.advance();
  assert.equal(store.cases.get("2026-12-05").source, "seed");
});
