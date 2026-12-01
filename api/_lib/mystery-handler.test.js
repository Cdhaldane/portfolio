const test = require("node:test");
const assert = require("node:assert/strict");
const { createMysteryHandler, DETECTIVES_PER_IP } = require("./mystery-handler");
const { LARKSPUR } = require("./mystery-seed");
const { QUESTIONS } = require("./mystery-case");
const { ClaudeError } = require("./mystery-claude");
const { fakeStore, fakeClaude } = require("./__fixtures__/mystery-fakes");

// 6 pm in Toronto on Dec 5 → tonight is 2026-12-05
const NOW = Date.UTC(2026, 11, 5, 23, 0);
const NO_LIMITS = { read: { limit: 1e6, windowMs: 1000 }, join: { limit: 1e6, windowMs: 1000 }, ask: { limit: 1e6, windowMs: 1000 } };

function setup({ answer, cap = 400, secret = "s3cret", now = NOW } = {}) {
  const store = fakeStore();
  const claude = fakeClaude({ answer });
  const advanced = [];
  const handler = createMysteryHandler({
    getSql: () => ({}),
    createStore: () => store,
    createPipeline: () => ({
      advance: async (o) => {
        advanced.push(o);
        return { tonight: "2026-12-05", steps: [] };
      },
    }),
    claude,
    now: () => now,
    limits: NO_LIMITS,
    nightlyCap: () => cap,
    cronSecret: () => secret,
  });
  const call = ({ method = "GET", action, query = {}, body, headers = {}, ip = "203.0.113.5" }) =>
    new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          resolve({ status: this.statusCode, body: payload, headers: this.headers });
          return this;
        },
      };
      handler({ method, query: { action, ...query }, body, headers: { "x-forwarded-for": ip, ...headers } }, res).catch(reject);
    });
  const join = async (name = "Sam", ip) => {
    const r = await call({ method: "POST", action: "mystery-join", body: { name }, ip });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const creds = { "x-nightcap-player": r.body.player.id, "x-nightcap-secret": r.body.player.secret };
    return { ...r.body, creds };
  };
  const ask = (creds, suspect, question) => call({ method: "POST", action: "mystery-ask", body: { suspect, question }, headers: creds });
  return { store, claude, call, join, ask, advanced };
}

test("tonight with nothing written plays the house case, and the file keeps its secrets", async () => {
  const { call, store } = setup();
  const r = await call({ action: "mystery" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["Cache-Control"], "no-store");
  assert.equal(r.body.night, "2026-12-05");
  assert.equal(r.body.source, "seed");
  assert.equal(r.body.case.title, LARKSPUR.title);
  assert.equal(r.body.case.number, 5);
  assert.equal(r.body.player, undefined);
  const text = JSON.stringify(r.body);
  // The motive options are public (they're the accusation's choices); the clues aren't.
  assert.ok(!text.includes("camel"));
  assert.ok(!text.includes("until Monday"));
  assert.ok(!text.includes("solution"));
  assert.equal(store.cases.get("2026-12-05").status, "ready");
});

test("a case Claude has finished for tonight is the one served", async () => {
  const { call, store } = setup();
  await store.claim("2026-12-05", "x");
  await store.setReady("2026-12-05", { ...LARKSPUR, title: "The Lighthouse Keeper" }, "ok");
  const r = await call({ action: "mystery" });
  assert.equal(r.body.source, "claude");
  assert.equal(r.body.case.title, "The Lighthouse Keeper");
});

test("signing the case log gives a detective 20 questions and an empty notebook", async () => {
  const { call, join } = setup();
  const j = await join("Inspector Sam");
  assert.match(j.player.id, /^[a-f0-9]{16}$/);
  assert.match(j.player.secret, /^[a-f0-9]{32}$/);
  assert.equal(j.state.left, QUESTIONS);
  assert.deepEqual(j.state.notebook, []);
  assert.equal(j.state.verdict, null);

  const again = await call({ action: "mystery", headers: j.creds });
  assert.equal(again.body.player.name, "Inspector Sam");

  const blank = await call({ method: "POST", action: "mystery-join", body: { name: "   " } });
  assert.equal(blank.status, 400);
  const bot = await call({ method: "POST", action: "mystery-join", body: { name: "x", website: "spam" } });
  assert.equal(bot.status, 200);
});

test("one address can't sign the log endlessly", async () => {
  const { call, join } = setup();
  for (let i = 0; i < DETECTIVES_PER_IP; i += 1) await join(`D${i}`);
  const r = await call({ method: "POST", action: "mystery-join", body: { name: "One more" } });
  assert.equal(r.status, 429);
  await join("Elsewhere", "198.51.100.9");
});

test("asking spends a question, keeps the suspect's memory, and notes only that suspect's facts", async () => {
  const { join, ask, claude } = setup({
    answer: (c, id, history) =>
      history.length
        ? { reply: "I told you, I was out back.", revealed: [] }
        : { reply: "I saw someone in a tan coat at the bin.", revealed: ["f9", "F11", "F13", "F9"] },
  });
  const { creds } = await join();
  const r = await ask(creds, "B", "  What did you see in the alley?  ");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.turn.question, "What did you see in the alley?");
  assert.deepEqual(r.body.turn.revealed, ["F9", "F11"]); // F13 is Lucie's
  assert.deepEqual(r.body.fresh.map((f) => f.id), ["F9", "F11"]);
  assert.deepEqual(r.body.notebook.map((f) => f.id), ["F9", "F11"]);
  assert.equal(r.body.left, QUESTIONS - 1);

  const again = await ask(creds, "B", "Where were you?");
  assert.deepEqual(again.body.fresh, []);
  assert.deepEqual(claude.calls.ask[1].history, ["What did you see in the alley?"]);
  await ask(creds, "C", "And you?");
  assert.deepEqual(claude.calls.ask[2].history, []);
});

test("questions need a detective, a real suspect and some words", async () => {
  const { join, ask } = setup();
  assert.equal((await ask({}, "B", "Hi")).status, 401);
  const { creds } = await join();
  assert.equal((await ask(creds, "Z", "Hi")).status, 400);
  assert.equal((await ask(creds, "B", "   ")).status, 400);
  const forged = { ...creds, "x-nightcap-secret": "0".repeat(32) };
  assert.equal((await ask(forged, "B", "Hi")).status, 401);
});

test("a question Claude fails to answer doesn't count", async () => {
  let down = true;
  const { join, ask, store } = setup({
    answer: () => (down ? new ClaudeError(502, "Claude is unavailable right now.") : { reply: "Fine.", revealed: [] }),
  });
  const { creds, player } = await join();
  const r = await ask(creds, "A", "Where were you?");
  assert.equal(r.status, 502);
  assert.match(r.body.error, /didn't cost a question/);
  assert.equal(store.players.get(player.id).asked, 0);
  assert.equal(store.cases.get("2026-12-05").asked, 0);
  down = false;
  assert.equal((await ask(creds, "A", "Where were you?")).body.left, QUESTIONS - 1);
});

test("twenty questions, then it's time to accuse", async () => {
  const { join, ask } = setup();
  const { creds } = await join();
  for (let i = 0; i < QUESTIONS; i += 1) assert.equal((await ask(creds, "A", `Q${i}`)).status, 200);
  const r = await ask(creds, "A", "One more?");
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "out_of_questions");
});

test("the nightly cap stops everyone once it's spent", async () => {
  const { join, ask, store } = setup({ cap: 2 });
  const a = await join("A");
  const b = await join("B");
  await ask(a.creds, "A", "1");
  await ask(b.creds, "A", "2");
  const r = await ask(a.creds, "A", "3");
  assert.equal(r.status, 429);
  assert.equal(r.body.code, "night_cap");
  assert.equal(store.players.get(a.player.id).asked, 1);
});

test("a wrong accusation scores nothing but still opens the file", async () => {
  const { join, call, ask } = setup();
  const { creds } = await join("Wrong-Way");
  const r = await call({ method: "POST", action: "mystery-accuse", body: { suspect: "A", motive: 2 }, headers: creds });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.verdict, { accused: "A", motive: 2, solved: false, motiveRight: false, score: 0 });
  assert.equal(r.body.solution.killer, "E");
  assert.ok(r.body.solution.story.includes("Imogen"));
  assert.equal(r.body.board[0].name, "Wrong-Way");

  const twice = await call({ method: "POST", action: "mystery-accuse", body: { suspect: "E", motive: 0 }, headers: creds });
  assert.equal(twice.status, 409);
  assert.equal((await ask(creds, "B", "Still there?")).status, 409);

  const state = await call({ action: "mystery", headers: creds });
  assert.equal(state.body.player.verdict.solved, false);
  assert.equal(state.body.player.solution.killer, "E");
});

test("naming the killer and the motive scores the most for the fewest questions", async () => {
  const { join, call, ask } = setup();
  const { creds } = await join("Sharp");
  for (let i = 0; i < 6; i += 1) await ask(creds, "C", `Q${i}`);
  const r = await call({ method: "POST", action: "mystery-accuse", body: { suspect: "E", motive: 0 }, headers: creds });
  assert.deepEqual(r.body.verdict, { accused: "E", motive: 0, solved: true, motiveRight: true, score: 500 + 250 + 10 * (QUESTIONS - 6) });

  const lucky = await join("Lucky");
  await call({ method: "POST", action: "mystery-accuse", body: { suspect: "E", motive: 3 }, headers: lucky.creds });
  const board = await call({ action: "mystery-board" });
  assert.deepEqual(board.body.entries.map((e) => e.name), ["Sharp", "Lucky"]);
});

test("an accusation needs a real suspect and motive", async () => {
  const { join, call } = setup();
  const { creds } = await join();
  assert.equal((await call({ method: "POST", action: "mystery-accuse", body: { suspect: "Q", motive: 0 }, headers: creds })).status, 400);
  assert.equal((await call({ method: "POST", action: "mystery-accuse", body: { suspect: "E", motive: 4 }, headers: creds })).status, 400);
  assert.equal((await call({ method: "POST", action: "mystery-accuse", body: { suspect: "E", motive: "0" }, headers: creds })).status, 400);
});

test("tonight's answer stays sealed; past nights open, with the archive listing them", async () => {
  const { call, store } = setup();
  await store.installSeed("2026-12-04", LARKSPUR);
  assert.equal((await call({ action: "mystery-closed", query: { night: "2026-12-05" } })).status, 403);
  assert.equal((await call({ action: "mystery-closed", query: { night: "2026-12-09" } })).status, 403);
  assert.equal((await call({ action: "mystery-closed", query: { night: "2026-12-01" } })).status, 404);
  const closed = await call({ action: "mystery-closed", query: { night: "2026-12-04" } });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.solution.killer, "E");
  assert.equal(closed.body.case.number, 4);

  await call({ action: "mystery" }); // tonight exists too, but isn't archived yet
  const archive = await call({ action: "mystery-archive" });
  assert.deepEqual(archive.body.entries.map((e) => e.night), ["2026-12-04"]);
  assert.equal(archive.body.entries[0].number, 4);
});

test("the cron needs its secret", async () => {
  const { call, advanced } = setup();
  assert.equal((await call({ action: "mystery-cron" })).status, 401);
  assert.equal((await call({ action: "mystery-cron", headers: { authorization: "Bearer nope" } })).status, 401);
  const ok = await call({ action: "mystery-cron", headers: { authorization: "Bearer s3cret" } });
  assert.equal(ok.status, 200);
  assert.equal(advanced.length, 1);

  const unset = setup({ secret: "" });
  assert.equal((await unset.call({ action: "mystery-cron", headers: { authorization: "Bearer " } })).status, 503);
});

test("unknown routes and methods", async () => {
  const { call } = setup();
  assert.equal((await call({ action: "mystery-nope" })).status, 404);
  const r = await call({ method: "DELETE", action: "mystery" });
  assert.equal(r.status, 405);
  assert.equal(r.headers.Allow, "GET");
});

test("without a database it says so instead of crashing", async () => {
  const handler = createMysteryHandler({ getSql: () => null, createStore: fakeStore, createPipeline: () => ({}), claude: fakeClaude() });
  const r = await new Promise((resolve) => {
    const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
    handler({ method: "GET", query: { action: "mystery" }, headers: {} }, res);
  });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, "db_unconfigured");
});
