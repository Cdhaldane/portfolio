const test = require("node:test");
const assert = require("node:assert/strict");
const pass = require("./geo-pass");
const { createGeoHandler } = require("./geo-handler");

class HttpError extends Error {
  constructor(status, payload) {
    super(payload.error);
    this.status = status;
    this.payload = payload;
  }
}

const SECRET = "test-secret-not-a-real-key";
const CHA = "user_charlie";
const VAN = "user_vanessa";
const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-12-20T15:00:00Z");
const TEN = [1, 1, 2, 0, 3, 1, 1, 1, 2, 1]; // 23 points
const PERFECT = Array(10).fill(1);

/**
 * A handler wired to in-memory fakes. Clerk is stood in for by tokens that
 * name their user ("good:<id>"); the pass is the real one, signed with a test
 * secret; the database is two Maps.
 */
function setup({ allowed = [CHA, VAN], sql = true, clerk = true } = {}) {
  const clock = { now: START };
  const players = new Map();
  const daily = new Map();
  const calls = { auth: [] };
  const signed = {
    mint: (userId, opts) => pass.mint(userId, { ...opts, secret: SECRET }),
    read: (token, opts) => pass.read(token, { ...opts, secret: SECRET }),
    fromCookieHeader: pass.fromCookieHeader,
    setCookie: pass.setCookie,
    clearCookie: pass.clearCookie,
  };
  const requireUser = async (req, opts) => {
    calls.auth.push(opts);
    if (!clerk) throw new HttpError(503, { error: "Auth isn't configured.", code: "unconfigured" });
    const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
    if (!token.startsWith("good:")) throw new HttpError(401, { error: "Session invalid or expired.", code: "unauthenticated" });
    const userId = token.slice(5);
    if (!allowed.includes(userId)) throw new HttpError(403, { error: "Not on the list.", code: "not_allowlisted", userId });
    return { userId };
  };
  const db = {
    ensureGeoTables: async () => {},
    touchPlayer: async (_sql, userId, name) => {
      const was = players.get(userId) || { name: "", progress: null };
      players.set(userId, { ...was, name: name || was.name });
    },
    listPlayers: async () => [...players].map(([id, p]) => ({ id, name: p.name })),
    listDays: async (_sql, since) =>
      [...daily.values()].filter((d) => d.day >= since).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)),
    saveDays: async (_sql, userId, days) => {
      for (const d of days) {
        const key = `${userId}:${d.day}`;
        if (!daily.has(key)) daily.set(key, { day: d.day, player: userId, marks: Array.from(d.marks, Number), ms: d.ms });
      }
    },
    getProgress: async (_sql, userId) => (players.get(userId) || {}).progress || null,
    saveProgress: async (_sql, userId, progress) => {
      players.set(userId, { ...(players.get(userId) || { name: "" }), progress });
    },
  };
  const handler = createGeoHandler({
    requireUser,
    HttpError,
    allowedUserIds: () => allowed,
    pass: signed,
    getSql: () => (sql ? {} : null),
    db,
    now: () => clock.now,
  });
  return { handler, clock, players, daily, calls, allowed };
}

function call(handler, { method = "GET", body, token, cookie, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    payload: undefined,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.payload = data;
      return this;
    },
  };
  const req = {
    method,
    query: { action: "geo" },
    body,
    headers: {
      host: "www.charliehaldane.ca",
      "x-forwarded-proto": "https",
      ...(method === "POST" ? { "sec-fetch-site": "same-origin" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
  };
  return handler(req, res).then(() => res);
}

/** The cookie a browser would now be holding, read off a response's Set-Cookie. */
const jar = (res) => String(res.headers["set-cookie"] || "").split(";")[0];

/** Sign in with Clerk once, the way the page does, and keep the pass. */
async function signIn(handler, userId, name) {
  const res = await call(handler, { method: "POST", token: `good:${userId}`, body: { action: "hello", name } });
  assert.equal(res.statusCode, 200);
  return jar(res);
}

test("nobody is told anything without a sign-in", async () => {
  const { handler } = setup();
  const res = await call(handler);
  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.code, "unauthenticated");
  assert.equal(res.headers["cache-control"], "no-store");
  // Not even that the database is missing.
  const bare = setup({ sql: false });
  assert.equal((await call(bare.handler)).statusCode, 401);
  assert.equal((await call(bare.handler, { method: "PUT" })).statusCode, 405);
});

test("one Clerk sign-in gives the device a pass, and the pass is enough from then on", async () => {
  const { handler, calls } = setup();
  const hello = await call(handler, { method: "POST", token: `good:${CHA}`, body: { action: "hello", name: "  Charlie " } });
  assert.equal(hello.statusCode, 200);
  assert.deepEqual(calls.auth[0], { allowlistEnv: "BUDGET_ALLOWED_USER_IDS", product: "Geo" });
  assert.match(hello.headers["set-cookie"], /^geo_pass=v1\..+; Path=\/api\/game; Max-Age=34560000; HttpOnly; SameSite=Strict; Secure$/);
  assert.deepEqual(hello.payload, {
    ok: true,
    me: { id: CHA, name: "Charlie" },
    players: [{ id: CHA, name: "Charlie" }],
    days: [],
    progress: null,
  });

  // Later visits carry no Clerk token at all.
  const cookie = jar(hello);
  const back = await call(handler, { cookie });
  assert.equal(back.statusCode, 200);
  assert.deepEqual(back.payload.me, { id: CHA, name: "Charlie" });
  assert.equal(calls.auth.length, 1); // Clerk was never asked again
  assert.equal(back.headers["set-cookie"], undefined); // a fresh pass isn't rewritten on every request
});

test("a Clerk token that has run out falls back to the pass", async () => {
  const { handler } = setup();
  const cookie = await signIn(handler, CHA, "Charlie");
  const res = await call(handler, { cookie, token: "expired" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.me.id, CHA);
  // With neither, it is a plain 401.
  assert.equal((await call(handler, { token: "expired" })).statusCode, 401);
  // A wrapper that stringifies a missing token is not a token.
  assert.equal((await call(handler, { cookie, token: "null" })).statusCode, 200);
});

test("the pass renews itself in use and runs out after 400 idle days", async () => {
  const { handler, clock } = setup();
  const cookie = await signIn(handler, CHA, "Charlie");

  clock.now = START + 30 * DAY;
  const month = await call(handler, { cookie });
  assert.equal(month.statusCode, 200);
  assert.match(month.headers["set-cookie"], /^geo_pass=v1\./);
  const renewed = jar(month);
  assert.notEqual(renewed, cookie);

  // The renewed pass carries on from the day it was issued...
  clock.now = START + 420 * DAY;
  assert.equal((await call(handler, { cookie: renewed })).statusCode, 200);
  // ...while the first one, never renewed, is long dead.
  assert.equal((await call(handler, { cookie })).statusCode, 401);
});

test("the allowlist is checked every time, pass or no pass", async () => {
  const world = setup();
  const cookie = await signIn(world.handler, VAN, "Vanessa");
  assert.equal((await call(world.handler, { cookie })).statusCode, 200);

  // Taken off the list: her pass stops working and is taken back.
  world.allowed.splice(world.allowed.indexOf(VAN), 1);
  const gone = await call(world.handler, { cookie });
  assert.equal(gone.statusCode, 403);
  assert.deepEqual(gone.payload, { error: "This account isn't on the Geo allowlist.", code: "not_allowlisted", userId: VAN });
  assert.match(gone.headers["set-cookie"], /^geo_pass=; .*Max-Age=0/);

  // A stranger with a real Clerk session gets their own id back, and no pass.
  const stranger = await call(world.handler, { method: "POST", token: "good:user_stranger", body: { action: "hello" } });
  assert.equal(stranger.statusCode, 403);
  assert.equal(stranger.payload.userId, "user_stranger");
  assert.equal(stranger.headers["set-cookie"], undefined);
  assert.equal(world.players.has("user_stranger"), false);
});

test("a forged pass is just not signed in", async () => {
  const { handler } = setup();
  const forged = pass.mint(CHA, { secret: "someone-else's-secret", now: START });
  assert.equal((await call(handler, { cookie: `geo_pass=${forged}` })).statusCode, 401);
  assert.equal((await call(handler, { cookie: "geo_pass=v1.aaa.1.bbb" })).statusCode, 401);
});

test("both players' days line up on one board, and the first result for a day stands", async () => {
  const { handler } = setup();
  const cha = await signIn(handler, CHA, "Charlie");
  const van = await signIn(handler, VAN, "Vanessa");

  const first = await call(handler, {
    method: "POST",
    cookie: cha,
    body: { action: "days", days: [{ day: "2026-12-19", marks: TEN, ms: 65000 }, { day: "2026-12-20", marks: PERFECT, ms: 40000 }] },
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.payload.days.length, 2);

  await call(handler, { method: "POST", cookie: van, body: { action: "days", days: [{ day: "2026-12-20", marks: TEN, ms: 90000 }] } });

  // Charlie tries to better yesterday from another device. It doesn't take.
  await call(handler, { method: "POST", cookie: cha, body: { action: "days", days: [{ day: "2026-12-19", marks: PERFECT, ms: 1 }] } });

  const board = (await call(handler, { cookie: van })).payload;
  assert.deepEqual(board.me, { id: VAN, name: "Vanessa" });
  assert.deepEqual(board.players, [
    { id: VAN, name: "Vanessa" }, // whoever is asking comes first
    { id: CHA, name: "Charlie" },
  ]);
  assert.deepEqual(board.days, [
    { day: "2026-12-19", player: CHA, marks: TEN, ms: 65000 },
    { day: "2026-12-20", player: CHA, marks: PERFECT, ms: 40000 },
    { day: "2026-12-20", player: VAN, marks: TEN, ms: 90000 },
  ]);
});

test("a save with nothing usable in it changes nothing", async () => {
  const { handler, daily } = setup();
  const cookie = await signIn(handler, CHA, "Charlie");
  const junk = await call(handler, { method: "POST", cookie, body: { action: "days", days: [{ day: "2020-01-01", marks: TEN }, { day: "2026-12-20", marks: [9] }] } });
  assert.equal(junk.statusCode, 200);
  assert.equal(daily.size, 0);
  assert.equal((await call(handler, { method: "POST", cookie, body: { action: "days", days: "all of them" } })).statusCode, 400);
  assert.equal((await call(handler, { method: "POST", cookie, body: { action: "dance" } })).statusCode, 400);
  assert.equal((await call(handler, { method: "POST", cookie, body: "nope" })).statusCode, 400);
});

test("training progress from two devices is folded together, never overwritten", async () => {
  const { handler } = setup();
  const cookie = await signIn(handler, VAN, "Vanessa");
  const phone = await call(handler, {
    method: "POST",
    cookie,
    body: { action: "progress", mastery: { "c:004": [4, 8, 6], "k:250": [1, 1, 1] }, bestStreak: 9 },
  });
  assert.equal(phone.statusCode, 200);

  // A laptop that loaded before the phone played, saving what it has.
  const laptop = await call(handler, {
    method: "POST",
    cookie,
    body: { action: "progress", mastery: { "c:004": [2, 5, 3], "c:008": [1, 2, 2], nonsense: [1] }, bestStreak: 4 },
  });
  assert.deepEqual(laptop.payload, {
    ok: true,
    progress: { mastery: { "c:004": [4, 8, 6], "k:250": [1, 1, 1], "c:008": [1, 2, 2] }, bestStreak: 9 },
  });
  assert.deepEqual((await call(handler, { cookie })).payload.progress, laptop.payload.progress);
  assert.equal((await call(handler, { method: "POST", cookie, body: { action: "progress", mastery: [] } })).statusCode, 400);
});

test("signing out forgets the device", async () => {
  const { handler } = setup();
  const cookie = await signIn(handler, CHA, "Charlie");
  const bye = await call(handler, { method: "POST", cookie, body: { action: "bye" } });
  assert.equal(bye.statusCode, 200);
  assert.equal(bye.headers["set-cookie"], "geo_pass=; Path=/api/game; Max-Age=0; HttpOnly; SameSite=Strict; Secure");
  // Works signed out too, so a half-signed-in page can always get clear.
  assert.equal((await call(handler, { method: "POST", body: { action: "bye" } })).statusCode, 200);
});

test("writes only count when they come from the page itself", async () => {
  const { handler, daily } = setup();
  const cookie = await signIn(handler, CHA, "Charlie");
  const days = { action: "days", days: [{ day: "2026-12-20", marks: PERFECT }] };

  const crossSite = await call(handler, { method: "POST", cookie, body: days, headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(crossSite.statusCode, 403);
  assert.equal(crossSite.payload.code, "cross_site");

  // An older browser sends no Sec-Fetch-Site: the Origin has to match the host.
  const elsewhere = await call(handler, {
    method: "POST",
    cookie,
    body: days,
    headers: { "sec-fetch-site": undefined, origin: "https://evil.example" },
  });
  assert.equal(elsewhere.statusCode, 403);
  assert.equal(daily.size, 0);

  const home = await call(handler, {
    method: "POST",
    cookie,
    body: days,
    headers: { "sec-fetch-site": undefined, origin: "https://www.charliehaldane.ca" },
  });
  assert.equal(home.statusCode, 200);
  assert.equal(daily.size, 1);
});

test("localhost gets a cookie it can keep over plain http", async () => {
  const { handler } = setup();
  const res = await call(handler, {
    method: "POST",
    token: `good:${CHA}`,
    body: { action: "hello", name: "Charlie" },
    headers: { host: "localhost:3000", "x-forwarded-proto": "http" },
  });
  assert.equal(res.headers["set-cookie"].includes("Secure"), false);
});

test("a signed-in player with no database is told so; anyone else still isn't", async () => {
  const { handler } = setup({ sql: false });
  const res = await call(handler, { method: "POST", token: `good:${CHA}`, body: { action: "hello" } });
  assert.equal(res.statusCode, 503);
  assert.equal(res.payload.code, "unconfigured");
});

test("with Clerk not set up, a token gets the same answer the other private pages give", async () => {
  const { handler } = setup({ clerk: false });
  const res = await call(handler, { method: "POST", token: `good:${CHA}`, body: { action: "hello" } });
  assert.equal(res.statusCode, 503);
});

test("an oversized body is refused before anything is read from it", async () => {
  const { handler, calls } = setup();
  const res = await call(handler, { method: "POST", token: `good:${CHA}`, body: { action: "hello", name: "x".repeat(100 * 1024) } });
  assert.equal(res.statusCode, 413);
  assert.equal(calls.auth.length, 0);
});
