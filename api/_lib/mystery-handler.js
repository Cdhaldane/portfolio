// The NIGHTCAP request handler, built from injected dependencies so the rules
// are unit-tested without Neon or Claude (mystery-handler.test.js). NOT an
// endpoint; api/_lib/handlers/mystery.js wires it up behind api/game/[action].js.
//
//   GET  /api/game/mystery                    tonight's case file (+ your game, with player headers)
//   POST /api/game/mystery-join    { name }   sign the case log → { player: { id, secret, night } }
//   POST /api/game/mystery-ask     { suspect, question }        [player]
//   POST /api/game/mystery-accuse  { suspect, motive }          [player]  → verdict + solution
//   GET  /api/game/mystery-board?night=       a night's leaderboard
//   GET  /api/game/mystery-archive            past nights
//   GET  /api/game/mystery-closed?night=      a past night's file and solution
//   GET  /api/game/mystery-cron               advance the pipeline  [Bearer CRON_SECRET]
//
// [player] = X-Nightcap-Player and X-Nightcap-Secret headers. The secret is a
// random 128-bit token stored only as a SHA-256 hash; there are no accounts.
// What a night's questions can cost is capped twice: 20 per detective, and
// MYSTERY_NIGHTLY_QUESTIONS (default 400) across everyone.
const crypto = require("crypto");
const { createLimiter, clientKey } = require("./top5-handler");
const C = require("./mystery-case");
const { LARKSPUR } = require("./mystery-seed");

const DEFAULT_LIMITS = Object.freeze({
  read: { limit: 240, windowMs: 60 * 1000 },
  join: { limit: 20, windowMs: 10 * 60 * 1000 },
  ask: { limit: 30, windowMs: 60 * 1000 }, // a whole party can share one IP
});
const DETECTIVES_PER_IP = 8; // per night: a party on one Wi-Fi, not a fresh 20 questions on demand
const QUESTION_MAX = 200;
const NAME_MAX = 20;

const token = (bytes) => crypto.randomBytes(bytes).toString("hex");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const matches = (secret, hash) => {
  const a = Buffer.from(sha(secret), "hex");
  const b = Buffer.from(String(hash || ""), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
// Typed by players: control characters are stripped on purpose.
const clean = (v, max) =>
  // eslint-disable-next-line no-control-regex
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

class Reply extends Error {
  constructor(status, payload) {
    super(payload.error || "reply");
    this.status = status;
    this.payload = payload;
  }
}
const fail = (status, error, extra = {}) => {
  throw new Reply(status, { error, ...extra });
};

const bodyOf = (req) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
const header = (req, name) => String((req.headers && req.headers[name]) || "");

function createMysteryHandler({
  getSql,
  createStore,
  createPipeline,
  claude,
  seed = LARKSPUR,
  now = () => Date.now(),
  limits = {},
  nightlyCap = () => Number(process.env.MYSTERY_NIGHTLY_QUESTIONS) || 400,
  cronSecret = () => process.env.CRON_SECRET,
}) {
  const allow = Object.fromEntries(Object.entries({ ...DEFAULT_LIMITS, ...limits }).map(([k, v]) => [k, createLimiter(v)]));
  const throttle = (bucket, key) => {
    if (!allow[bucket](key)) fail(429, "Easy, detective. Give it a second.");
  };

  // Checked on first use: a broken house case fails tonight's request, not module load.
  let house;
  const houseCase = () => {
    if (!house) {
      const h = C.sanitizeCase(seed);
      if (!h.ok) throw new Error(`The house case is broken: ${h.errors.join(" ")}`);
      house = h.value;
    }
    return house;
  };

  let store;
  async function storeOr503() {
    const sql = getSql();
    if (!sql) fail(503, "Nightcap's case files need the database, and it isn't connected here.", { code: "db_unconfigured" });
    if (!store) store = createStore(sql);
    await store.ensure();
    return store;
  }

  /** Tonight's live case, falling back to the house case when nothing's ready. */
  async function tonight(s) {
    const night = C.nightOf(now());
    let row = await s.getCase(night);
    if (!row || row.status !== "ready") {
      await s.installSeed(night, houseCase());
      row = await s.getCase(night);
    }
    return { night, row, c: row.data };
  }

  async function caseFor(s, night) {
    const row = await s.getCase(night);
    if (!row || row.status !== "ready") fail(404, "That case file is missing.");
    return row.data;
  }

  /** The detective named by the request headers, or null. */
  async function playerFrom(s, req) {
    const id = header(req, "x-nightcap-player");
    const secret = header(req, "x-nightcap-secret");
    if (!/^[a-f0-9]{16}$/.test(id) || !/^[a-f0-9]{32}$/.test(secret)) return null;
    const p = await s.getPlayer(id);
    return p && matches(secret, p.secret_hash) ? p : null;
  }
  async function requirePlayer(s, req) {
    const p = await playerFrom(s, req);
    if (!p) fail(401, "Sign the case log first.", { code: "no_player" });
    return p;
  }

  function verdictOf(p) {
    return p.accused_at || p.accused
      ? { accused: p.accused, motive: p.motive, solved: Boolean(p.solved), score: p.score || 0 }
      : null;
  }

  async function stateOf(s, c, p) {
    const turns = await s.turns(p.id);
    const verdict = verdictOf(p);
    return {
      id: p.id,
      name: p.name,
      night: p.night,
      asked: p.asked,
      left: Math.max(0, C.QUESTIONS - p.asked),
      notebook: C.notebookFacts(c, p.notebook || []),
      turns: turns.map((t) => ({ suspect: t.suspect, question: t.question, answer: t.answer, revealed: t.revealed || [] })),
      verdict: verdict ? { ...verdict, motiveRight: verdict.motive === c.solution.motive } : null,
      solution: verdict ? C.revealCase(c) : null,
    };
  }

  const boardOf = async (s, night) =>
    (await s.board(night)).map((r) => ({ name: r.name, asked: r.asked, solved: Boolean(r.solved), score: r.score || 0 }));

  // ---------------------------------------------------------------------

  async function getTonight(req, res) {
    const s = await storeOr503();
    const { night, row, c } = await tonight(s);
    const out = { night, source: row.source, case: C.publicCase(c, night) };
    const p = await playerFrom(s, req);
    if (p && p.night === night) out.player = await stateOf(s, c, p);
    return res.status(200).json(out);
  }

  async function postJoin(req, res) {
    const ip = clientKey(req);
    throttle("join", ip);
    const body = bodyOf(req);
    if (body.website) return res.status(200).json({ ok: true }); // honeypot
    const name = clean(body.name, NAME_MAX);
    if (!name) fail(400, `Sign with a name (${NAME_MAX} characters max).`);
    const s = await storeOr503();
    const { night, c } = await tonight(s);
    if ((await s.countPlayers(night, ip)) >= DETECTIVES_PER_IP) {
      fail(429, "This address has signed the case log enough times tonight. Team up on one detective.");
    }
    const id = token(8);
    const secret = token(16);
    await s.addPlayer({ id, night, name, secretHash: sha(secret), ipHash: ip });
    const p = await s.getPlayer(id);
    return res.status(201).json({ player: { id, secret, night }, state: await stateOf(s, c, p) });
  }

  async function postAsk(req, res) {
    throttle("ask", clientKey(req));
    const s = await storeOr503();
    const p = await requirePlayer(s, req);
    const c = await caseFor(s, p.night);
    const body = bodyOf(req);
    const suspect = c.suspects.find((x) => x.id === body.suspect);
    if (!suspect) fail(400, "Pick a suspect to question.");
    const question = clean(body.question, QUESTION_MAX);
    if (!question) fail(400, "Ask them something.");
    if (p.accused_at || p.accused) fail(409, "You've already made your accusation tonight.");
    if (p.asked >= C.QUESTIONS) fail(409, "You're out of questions. Time to name the killer.", { code: "out_of_questions" });

    if (!(await s.bumpAsked(p.night, nightlyCap()))) {
      fail(429, "The precinct's out of coffee: tonight's questions are all used up. Make your accusation, or come back tomorrow.", {
        code: "night_cap",
      });
    }
    const spent = await s.takeQuestion(p.id, C.QUESTIONS);
    if (!spent) {
      await s.unbumpAsked(p.night);
      fail(409, "You're out of questions. Time to name the killer.", { code: "out_of_questions" });
    }

    const history = (await s.turns(p.id)).filter((t) => t.suspect === suspect.id);
    let answer;
    try {
      answer = await claude.interrogate(c, suspect.id, history, question);
    } catch (e) {
      // The question didn't land, so it doesn't count.
      await s.giveBackQuestion(p.id);
      await s.unbumpAsked(p.night);
      if (e.status === 503) fail(503, "The suspects aren't talking tonight: Claude isn't set up on this server.", { code: "claude_unconfigured" });
      if (e.status === 429) fail(429, "The suspects need a minute. Try again shortly; it didn't cost a question.", { code: "busy" });
      if (!e.status) console.error("Nightcap ask error:", e);
      fail(502, `${suspect.name.split(" ")[0]} didn't answer. Try again; it didn't cost a question.`, { code: "claude_error" });
    }

    const theirs = new Set(c.facts.filter((f) => f.source === suspect.id).map((f) => f.id));
    const revealed = [...new Set(answer.revealed.map((x) => String(x).toUpperCase()))].filter((x) => theirs.has(x));
    const notebook = await s.addTurn({ playerId: p.id, suspect: suspect.id, question, answer: answer.reply, revealed });
    const known = new Set(p.notebook || []);
    return res.status(200).json({
      turn: { suspect: suspect.id, question, answer: answer.reply, revealed },
      fresh: C.notebookFacts(c, revealed.filter((x) => !known.has(x))),
      notebook: C.notebookFacts(c, notebook),
      asked: spent.asked,
      left: Math.max(0, C.QUESTIONS - spent.asked),
    });
  }

  async function postAccuse(req, res) {
    throttle("ask", clientKey(req));
    const s = await storeOr503();
    const p = await requirePlayer(s, req);
    const c = await caseFor(s, p.night);
    const body = bodyOf(req);
    if (!c.suspects.some((x) => x.id === body.suspect)) fail(400, "Name one of the suspects.");
    if (!Number.isInteger(body.motive) || body.motive < 0 || body.motive >= c.motives.length) fail(400, "Pick a motive.");
    const solved = body.suspect === c.solution.killer;
    const motiveRight = body.motive === c.solution.motive;
    const score = C.scoreFor({ solved, motiveRight, asked: p.asked });
    const done = await s.accuse(p.id, { accused: body.suspect, motive: body.motive, solved, score });
    if (!done) fail(409, "You've already made your accusation tonight.");
    return res.status(200).json({
      verdict: { accused: body.suspect, motive: body.motive, solved, motiveRight, score },
      solution: C.revealCase(c),
      board: await boardOf(s, p.night),
    });
  }

  async function getBoard(req, res) {
    const s = await storeOr503();
    const tonightKey = C.nightOf(now());
    const night = C.isNight(req.query && req.query.night) ? req.query.night : tonightKey;
    if (night > tonightKey) fail(404, "That night hasn't happened yet.");
    return res.status(200).json({ night, entries: await boardOf(s, night) });
  }

  async function getArchive(req, res) {
    const s = await storeOr503();
    const rows = await s.archive(C.nightOf(now()));
    return res.status(200).json({
      entries: rows.map((r) => ({
        night: r.night,
        number: C.caseNumber(r.night),
        title: r.title,
        tagline: r.tagline,
        played: r.played,
        solved: r.solved,
      })),
    });
  }

  async function getClosed(req, res) {
    const night = req.query && req.query.night;
    if (!C.isNight(night)) fail(400, "Which night?");
    // Tonight's answer stays sealed until the night turns over.
    if (night >= C.nightOf(now())) fail(403, "That case is still open.");
    const s = await storeOr503();
    const c = await caseFor(s, night);
    return res.status(200).json({ case: C.publicCase(c, night), solution: C.revealCase(c), board: await boardOf(s, night) });
  }

  async function runCron(req, res) {
    const secret = cronSecret();
    if (!secret) fail(503, "CRON_SECRET isn't set.");
    if (!safeEqual(header(req, "authorization"), `Bearer ${secret}`)) fail(401, "Unauthorized");
    const s = await storeOr503();
    const report = await createPipeline({ store: s, claude, now }).advance({ budgetMs: 240000 });
    return res.status(200).json({ ok: true, ...report });
  }

  const ROUTES = {
    mystery: { GET: getTonight },
    "mystery-join": { POST: postJoin },
    "mystery-ask": { POST: postAsk },
    "mystery-accuse": { POST: postAccuse },
    "mystery-board": { GET: getBoard },
    "mystery-archive": { GET: getArchive },
    "mystery-closed": { GET: getClosed },
    "mystery-cron": { GET: runCron, POST: runCron },
  };

  return async function mysteryHandler(req, res) {
    const action = String((req.query && req.query.action) || "");
    const route = ROUTES[action];
    if (!route) return res.status(404).json({ error: "Not found" });
    if (!route[req.method]) {
      res.setHeader("Allow", Object.keys(route).join(", "));
      return res.status(405).json({ error: "Method not allowed" });
    }
    res.setHeader("Cache-Control", "no-store");
    try {
      if (action !== "mystery-cron") throttle("read", clientKey(req));
      return await route[req.method](req, res);
    } catch (e) {
      if (e instanceof Reply) return res.status(e.status).json(e.payload);
      console.error("Nightcap error:", e);
      return res.status(500).json({ error: "Something went wrong at the precinct. Try again." });
    }
  };
}

module.exports = { createMysteryHandler, DETECTIVES_PER_IP, QUESTION_MAX };
